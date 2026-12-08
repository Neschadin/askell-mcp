import { describe, expect, test } from "bun:test";

import {
  buildBoundedListPayload,
  formatApiResponse,
  isMutatingMethod,
  limitText,
  truncateUtf8,
} from "./response-formatter.ts";

describe("truncateUtf8", () => {
  test("returns original when under limit", () => {
    expect(truncateUtf8("hello", 100)).toBe("hello");
  });

  test("cuts to max bytes without breaking UTF-8 or surrogate pairs", () => {
    const text = "áááá"; // 2 bytes each in UTF-8
    const out = truncateUtf8(text, 3);
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(3);
    expect(out).toBe("á");

    const emoji = "a🚀b"; // 1 + 4 + 1 bytes
    expect(truncateUtf8(emoji, 3)).toBe("a");
    expect(truncateUtf8(emoji, 5)).toBe("a🚀");
    expect(truncateUtf8(emoji, 0)).toBe("");
  });
});

describe("limitText", () => {
  test("marks truncation", () => {
    const result = limitText("abcdefghij", 5);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(5);
  });
});

describe("buildBoundedListPayload", () => {
  test("returns full payload when under maxBytes", () => {
    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/customers/" },
      items: [{ id: 1 }, { id: 2 }],
      maxBytes: 64_000,
    });

    expect(result.truncated).toBe(false);
    const parsed = JSON.parse(result.text) as {
      meta: { returnedCount: number; truncatedByMaxBytes: boolean };
      body: unknown[];
    };
    expect(parsed.body).toHaveLength(2);
    expect(parsed.meta.truncatedByMaxBytes).toBe(false);
  });

  test("truncates large lists to valid JSON under maxBytes", () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      id: i,
      name: `customer-${i}`,
      email: `user${i}@example.com`,
      description: "x".repeat(80),
    }));

    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/customers/", pageCount: 5 },
      items,
      maxBytes: 2_000,
    });

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(2_000);

    const parsed = JSON.parse(result.text) as {
      meta: {
        itemCount: number;
        returnedCount: number;
        truncatedByMaxBytes: boolean;
      };
      body: unknown[];
    };
    expect(parsed.meta.itemCount).toBe(200);
    expect(parsed.meta.returnedCount).toBe(parsed.body.length);
    expect(parsed.meta.truncatedByMaxBytes).toBe(true);
    expect(parsed.body.length).toBeGreaterThan(0);
    expect(parsed.body.length).toBeLessThan(200);
  });

  test("compacts all rows instead of dropping them when pretty JSON overflows", () => {
    const items = Array.from({ length: 80 }, (_, i) => ({
      id: 60_000 + i,
      start_date: "2026-07-07T12:00:00.825876Z",
      plan: {
        id: 1,
        name: "Grunnáskrift",
        description: "x".repeat(400),
      },
      customer: {
        id: i,
        customer_reference: `cust_${i}`,
        email: `user${i}@example.com`,
      },
      description: "y".repeat(800),
      billing_logs: Array.from({ length: 5 }, () => ({
        note: "z".repeat(120),
      })),
    }));

    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/subscriptions/" },
      items,
      maxBytes: 12_000,
    });

    const parsed = JSON.parse(result.text) as {
      meta: {
        itemCount: number;
        returnedCount: number;
        truncatedByMaxBytes: boolean;
        compacted?: boolean;
        compactedMode?: string;
      };
      body: Array<{
        id?: number;
        plan?: unknown;
        customer_reference?: unknown;
      }>;
    };

    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(12_000);
    expect(parsed.meta.itemCount).toBe(80);
    expect(parsed.meta.returnedCount).toBe(80);
    expect(parsed.meta.truncatedByMaxBytes).toBe(false);
    expect(parsed.meta.compacted).toBe(true);
    expect(parsed.body).toHaveLength(80);
  });

  test("502 subscription-like rows fit in a 64k budget", () => {
    const items = Array.from({ length: 502 }, (_, i) => ({
      id: 60_000 + i,
      start_date: "2026-07-07T12:00:00.825876Z",
      plan: { id: 1, name: i % 3 === 0 ? "Grunnáskrift" : "Plús" },
      customer: { id: i, customer_reference: `customer-reference-${i}` },
      description: "payload".repeat(80),
      billing_logs: [{ id: i, amount: 1000, currency: "ISK" }],
    }));

    const result = buildBoundedListPayload({
      status: 200,
      meta: { pagesFetched: 6 },
      items,
      maxBytes: 64_000,
    });

    const parsed = JSON.parse(result.text) as {
      meta: {
        itemCount: number;
        returnedCount: number;
        truncatedByMaxBytes: boolean;
        compacted?: boolean;
      };
      body: unknown[];
    };

    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(64_000);
    expect(parsed.meta.itemCount).toBe(502);
    expect(parsed.meta.returnedCount).toBe(502);
    expect(parsed.meta.truncatedByMaxBytes).toBe(false);
    expect(parsed.body).toHaveLength(502);
  });

  test("summary compact keeps coupon and promotion-code fields", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: `promo_${i}`,
      code: `SUMMER${i}`,
      coupon: "coupon_summer",
      valid: i % 2 === 0,
      duration: "once",
      active: true,
      created_at: "2026-01-01T00:00:00Z",
      metadata: { blob: "x".repeat(800) },
      restrictions: { minimum_amount: "1000", note: "y".repeat(400) },
    }));

    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/v2/promotion-codes/" },
      items,
      maxBytes: 8_000,
    });

    const parsed = JSON.parse(result.text) as {
      meta: { compacted?: boolean; compactedMode?: string };
      body: Array<{
        id?: string;
        code?: string;
        coupon?: string;
        valid?: boolean;
        duration?: string;
        metadata?: unknown;
      }>;
    };

    expect(parsed.meta.compacted).toBe(true);
    expect(parsed.body.length).toBeGreaterThan(0);
    expect(parsed.body[0]).toMatchObject({
      id: "promo_0",
      code: "SUMMER0",
      coupon: "coupon_summer",
      valid: true,
      duration: "once",
    });
    expect(parsed.body[0]).not.toHaveProperty("metadata");
    expect(parsed.body[0]).not.toHaveProperty("restrictions");
  });

  test("summary compact keeps partial-refund amounts", () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      state: "succeeded",
      amount: "5000.00",
      refunded_amount: "2500.00",
      refundable_amount: "2500.00",
      currency: "ISK",
      created_at: "2026-01-01T00:00:00Z",
      lines: [{ description: "x".repeat(500) }],
    }));

    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/v2/billing-runs/" },
      items,
      maxBytes: 8_000,
    });

    const parsed = JSON.parse(result.text) as {
      meta: { compacted?: boolean; compactedMode?: string };
      body: Array<{
        state?: string;
        refunded_amount?: string;
        refundable_amount?: string;
        lines?: unknown;
      }>;
    };

    expect(parsed.meta.compacted).toBe(true);
    expect(parsed.meta.compactedMode).toBe("summary");
    expect(parsed.body[0]).toMatchObject({
      state: "succeeded",
      refunded_amount: "2500.00",
      refundable_amount: "2500.00",
    });
    expect(parsed.body[0]).not.toHaveProperty("lines");
  });

  test("summary and index compact keep legacy migration fields", () => {
    const subscriptions = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      active: true,
      customer_reference: `cust_${i}`,
      billing_managed_by:
        i === 0 ? "subscription_contract" : "legacy_subscription",
      migrated_to_contract_id: i === 0 ? 126 : null,
      migrated_to_contract_item_id: i === 0 ? 199 : null,
      migration_effective_at: i === 0 ? "2026-01-01T00:00:00Z" : null,
      token: "subscription-token",
      billing_logs: [{ note: "x".repeat(800) }],
    }));

    const summaryRes = buildBoundedListPayload({
      status: 200,
      meta: { path: "/subscriptions/" },
      items: subscriptions,
      maxBytes: 16_000,
    });
    const summaryParsed = JSON.parse(summaryRes.text) as {
      meta: { compactedMode?: string };
      body: Array<Record<string, unknown>>;
    };
    expect(summaryParsed.meta.compactedMode).toBe("summary");
    expect(summaryParsed.body[0]).toMatchObject({
      id: 1,
      billing_managed_by: "subscription_contract",
      migrated_to_contract_id: 126,
      migrated_to_contract_item_id: 199,
      migration_effective_at: "2026-01-01T00:00:00Z",
    });
    expect(summaryParsed.body[0]).not.toHaveProperty("token");
    expect(summaryParsed.body[0]).not.toHaveProperty("billing_logs");

    const indexRes = buildBoundedListPayload({
      status: 200,
      meta: { path: "/subscriptions/" },
      items: subscriptions,
      maxBytes: 4_000,
    });
    const indexParsed = JSON.parse(indexRes.text) as {
      meta: { compactedMode?: string };
      body: Array<Record<string, unknown>>;
    };
    expect(indexParsed.meta.compactedMode).toBe("index");
    expect(indexParsed.body[0]).toMatchObject({
      id: 1,
      billing_managed_by: "subscription_contract",
      migrated_to_contract_id: 126,
    });
    expect(indexParsed.body[0]).not.toHaveProperty("token");
    expect(indexParsed.body[1]).toMatchObject({
      billing_managed_by: "legacy_subscription",
    });
    expect(indexParsed.body[1]).not.toHaveProperty("migrated_to_contract_id");
  });

  test("index compact keeps customer-facing promotion code", () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      id: `promo_${i}`,
      code: `WINTER${i}`,
      coupon: "coupon_winter",
      valid: true,
      active: true,
      created_at: "2026-01-01T00:00:00Z",
      name: `Promo ${i}`,
      metadata: { blob: "z".repeat(200) },
    }));

    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/v2/promotion-codes/" },
      items,
      maxBytes: 6_000,
    });

    const parsed = JSON.parse(result.text) as {
      meta: { compacted?: boolean; compactedMode?: string };
      body: Array<{ id?: string; code?: string; coupon?: unknown }>;
    };

    expect(parsed.meta.compacted).toBe(true);
    expect(parsed.body[0]?.code).toBe("WINTER0");
    expect(parsed.body[0]?.id).toBe("promo_0");
  });

  test("summary and index compact keep V2ClaimRule, V2ClaimTemplate, and BillingRun.claim fields", () => {
    const runs = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      state: "pending_external",
      total_amount: "2990.00",
      currency: "ISK",
      claim: {
        id: 500 + i,
        claim_number: "054966000123",
        state: "sent_to_bank",
        status: "unpaid",
        due_date: "2026-12-01",
        final_due_date: "2026-12-15",
        amount: "2990",
        payor_id: "0101302989",
      },
      lines: [{ description: "x".repeat(600) }],
    }));

    const summaryRes = buildBoundedListPayload({
      status: 200,
      meta: { path: "/v2/billing-runs/" },
      items: runs,
      maxBytes: 12_000,
    });
    const summaryParsed = JSON.parse(summaryRes.text) as {
      meta: { compactedMode?: string };
      body: Array<{ claim?: Record<string, unknown> }>;
    };
    expect(summaryParsed.meta.compactedMode).toBe("summary");
    expect(summaryParsed.body[0]?.claim).toMatchObject({
      id: 500,
      claim_number: "054966000123",
      state: "sent_to_bank",
      status: "unpaid",
      final_due_date: "2026-12-15",
    });

    const combined = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      state: "pending_external",
      total_amount: "2990.00",
      payer:
        i === 0
          ? { id: 9, customer_reference: "employer", email: "a@b.c" }
          : null,
      claim:
        i === 0
          ? {
              id: 1,
              state: "sent_to_bank",
              status: "unpaid",
              amount: "8970",
              combined: true,
              billing_run_count: 3,
              run_amount: "2990",
              notice_fee: "250",
            }
          : null,
      claim_batch:
        i === 1
          ? {
              id: 4,
              state: "open",
              billing_date: "2026-12-08",
              issues_after: "2026-12-08T15:00:00Z",
              billing_run_count: 2,
              run_amount: "2990",
            }
          : null,
      lines: [{ description: "x".repeat(800) }],
    }));
    const combinedRes = buildBoundedListPayload({
      status: 200,
      meta: { path: "/v2/billing-runs/" },
      items: combined,
      maxBytes: 14_000,
    });
    const combinedParsed = JSON.parse(combinedRes.text) as {
      meta: { compactedMode?: string };
      body: Array<{
        payer?: { id?: number; customer_reference?: string; email?: string };
        claim?: Record<string, unknown>;
        claim_batch?: Record<string, unknown>;
      }>;
    };
    expect(combinedParsed.meta.compactedMode).toBe("summary");
    expect(combinedParsed.body[0]?.payer).toEqual({
      id: 9,
      customer_reference: "employer",
    });
    expect(combinedParsed.body[0]?.claim).toMatchObject({
      combined: true,
      billing_run_count: 3,
      run_amount: "2990",
    });
    expect(combinedParsed.body[0]?.claim).not.toHaveProperty("notice_fee");
    expect(combinedParsed.body[1]?.claim_batch).toEqual({
      id: 4,
      state: "open",
      billing_date: "2026-12-08",
      issues_after: "2026-12-08T15:00:00Z",
      billing_run_count: 2,
      run_amount: "2990",
    });
    expect(combinedParsed.body[1]?.payer).toBeNull();

    const templates = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      bank_account: `0549-26-510${String(i).padStart(3, "0")}`,
      category: "G8",
      company_id: "5501002290",
      extra: "z".repeat(300),
    }));
    const indexRes = buildBoundedListPayload({
      status: 200,
      meta: { path: "/v2/claim-templates/" },
      items: templates,
      maxBytes: 7_500,
    });
    const indexParsed = JSON.parse(indexRes.text) as {
      meta: { compactedMode?: string };
      body: Array<{ id?: number; bank_account?: string; category?: string }>;
    };
    expect(indexParsed.meta.compactedMode).toBe("index");
    expect(indexParsed.body[0]).toEqual({
      id: 1,
      bank_account: "0549-26-510000",
      category: "G8",
    });
  });
});

describe("formatApiResponse", () => {
  test("redacts hmac_secret in JSON bodies", () => {
    const secret = "live-hmac-secret-value";
    const result = formatApiResponse(
      200,
      new Headers({ "content-type": "application/json" }),
      JSON.stringify([
        {
          id: 1,
          event: "payment.*",
          hmac_digest: "SHA512",
          hmac_secret: secret,
        },
      ]),
      64_000,
    );

    expect(result.text).not.toContain(secret);
    const parsed = JSON.parse(result.text) as {
      body: Array<{ hmac_secret: string; hmac_digest: string }>;
    };
    expect(parsed.body[0]?.hmac_digest).toBe("SHA512");
    expect(parsed.body[0]?.hmac_secret).toBe(`<redacted len=${secret.length}>`);
  });
});

describe("buildBoundedListPayload secrets", () => {
  test("redacts hmac_secret before compacting", () => {
    const secret = "paginate-hmac-secret";
    const result = buildBoundedListPayload({
      status: 200,
      meta: { path: "/webhooks/" },
      items: [{ id: 1, event: "checkout.*", hmac_secret: secret, uuid: "u1" }],
      maxBytes: 64_000,
    });

    expect(result.text).not.toContain(secret);
    const parsed = JSON.parse(result.text) as {
      body: Array<{ hmac_secret: string }>;
    };
    expect(parsed.body[0]?.hmac_secret).toBe(`<redacted len=${secret.length}>`);
  });
});

describe("isMutatingMethod", () => {
  test("GET/HEAD/OPTIONS are read-only", () => {
    expect(isMutatingMethod("GET")).toBe(false);
    expect(isMutatingMethod("head")).toBe(false);
    expect(isMutatingMethod("OPTIONS")).toBe(false);
  });

  test("POST/PUT/PATCH/DELETE mutate", () => {
    expect(isMutatingMethod("POST")).toBe(true);
    expect(isMutatingMethod("put")).toBe(true);
    expect(isMutatingMethod("PATCH")).toBe(true);
    expect(isMutatingMethod("DELETE")).toBe(true);
  });
});
