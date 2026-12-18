import { describe, expect, test } from "bun:test";
import {
  InMemoryTransport,
  type JSONRPCMessage,
} from "@modelcontextprotocol/server";

import {
  PRODUCTION_API_BASE_URL,
  SANDBOX_API_BASE_URL,
  type AppConfig,
} from "./config.ts";
import {
  MAX_TOOL_INPUT_ELEMENTS,
  buildServerInstructions,
  createServer,
} from "./server.ts";
import { loadPublishedSkills } from "./skills.ts";
import { PACKAGE_VERSION } from "./version.ts";
import packageJson from "../package.json" with { type: "json" };

const baseConfig: AppConfig = {
  askellEnv: "production",
  apiBaseUrl: PRODUCTION_API_BASE_URL,
  secretApiKey: "secret.key",
  responseMaxBytes: 131_072,
  mutationGate: "auto",
};

async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const server = createServer(baseConfig, await loadPublishedSkills());
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  try {
    const response = await new Promise<JSONRPCMessage>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("tools/call timed out")),
        2000,
      );
      clientTransport.onmessage = (message) => {
        if (
          message &&
          typeof message === "object" &&
          "id" in message &&
          message.id === 1
        ) {
          clearTimeout(timer);
          resolve(message);
        }
      };
      void clientTransport.start().then(() =>
        clientTransport.send({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      );
    });

    if (!("result" in response) || response.result == null) {
      throw new Error(`expected tool result, got ${JSON.stringify(response)}`);
    }

    const result = response.result as {
      isError?: boolean;
      content?: Array<{ text?: string }>;
    };
    return {
      isError: result.isError === true,
      text: result.content?.[0]?.text ?? "",
    };
  } finally {
    await server.close();
  }
}

describe("maxToolInputElements", () => {
  test("rejects a tools/call whose arguments exceed the element cap", async () => {
    const noise: Record<string, number> = {};
    for (let index = 0; index < MAX_TOOL_INPUT_ELEMENTS; index += 1) {
      noise[String(index)] = 1;
    }

    const result = await callTool("askell_list_operations", { noise });

    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      `Invalid arguments for tool askell_list_operations: arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
    );
  });

  test("still runs a small local tool call", async () => {
    const result = await callTool("askell_list_operations", { limit: 1 });

    expect(result.isError).toBe(false);
    expect(result.text).toContain('"returned": 1');
  });
});

describe("PACKAGE_VERSION", () => {
  test("matches package.json (MCP initialize version)", () => {
    expect(PACKAGE_VERSION).toBe(packageJson.version);
  });
});

describe("buildServerInstructions", () => {
  test("names the sandbox instance without treating it as production", () => {
    const sandbox = buildServerInstructions({
      ...baseConfig,
      askellEnv: "sandbox",
      apiBaseUrl: SANDBOX_API_BASE_URL,
    });

    expect(sandbox).toContain(
      `This instance: sandbox (${SANDBOX_API_BASE_URL})`,
    );
    expect(sandbox).toContain(`production: ${PRODUCTION_API_BASE_URL}`);
    expect(sandbox).toContain(
      `sandbox (isolated tenant, separate API keys): ${SANDBOX_API_BASE_URL}`,
    );
    expect(sandbox).toContain("ASKELL_ENV=production|sandbox");
    expect(sandbox).toContain("askell_list_operations");
    expect(sandbox).toContain("hmac_secret");
    expect(sandbox).toContain("<redacted len=N>");
    expect(sandbox).not.toContain(
      `This instance: production (${PRODUCTION_API_BASE_URL})`,
    );
  });

  test("defaults instance to production", () => {
    const prod = buildServerInstructions(baseConfig);
    expect(prod).toContain(
      `This instance: production (${PRODUCTION_API_BASE_URL})`,
    );
  });

  test("labels a custom API base", () => {
    const custom = buildServerInstructions({
      ...baseConfig,
      askellEnv: "custom",
      apiBaseUrl: "http://localhost:8000/api",
    });
    expect(custom).toContain(
      "This instance: custom API base http://localhost:8000/api",
    );
  });

  test("encodes v2 quote combo, finalize PM, shipping, claims, and PATCH traps", () => {
    const text = buildServerInstructions(baseConfig);

    expect(text).toContain("https://docs.askell.is/llms.txt");
    expect(text).not.toContain("https://docs.askell.is/api/");
    expect(text).toContain("pass customer (numeric id)");
    expect(text).toContain("combo_discounts[]");
    expect(text).toContain("Combo is automatic, not apply-code");
    expect(text).toContain(
      "recurring offer needs a verified payment method even when due-now/total is 0",
    );
    expect(text).toContain('Live docs still say "unless 0 ISK"');
    expect(text).toContain("shipping {option, location_id?}");
    expect(text).toContain("No shipping-options list in OpenAPI");
    expect(text).toContain("contract.shipping_selection");
    expect(text).toContain("GET contract.subscriber_page");
    expect(text).toContain("Not checkout_url, not v1 /public/payments/{id}/");
    expect(text).toContain(
      "First-period subtotal/tax/total already include coupon + combo",
    );
    expect(text).toContain("quote.recurring_* include combo, not the coupon");
    expect(text).toContain("discount.recurring_final_amount");
    expect(text).toContain("discount.after_trial_final_amount");
    expect(text).toContain("allowed_origin");
    expect(text).toContain("Rejected on /v2/checkout-sessions/");
    expect(text).toContain("initial_billing_run_id");
    expect(text).toContain("activation_skipped");
    expect(text).toContain("stays pending past expires_at");
    expect(text).toContain("either finalize endpoint");
    expect(text).toContain("GET /v2/fulfillment-orders/");
    expect(text).toContain("fulfillment_order.* webhooks");
    expect(text).toContain("shipping_code shipping_not_available");
    expect(text).toContain("shipping_fee");
    expect(text).toContain("POST .../{id}/fulfill/");
    expect(text).toContain("POST .../{id}/cancel/");
    expect(text).toContain(
      "order_cancelled | order_fulfilled | booking_in_progress",
    );
    expect(text).toContain('shipment.handler ""');
    expect(text).toContain("CRUD /v2/coupons/");
    expect(text).toContain("/v2/promotion-codes/");
    expect(text).toContain("exactly one of amount_off+currency or percent_off");
    expect(text).toContain("active=false");
    expect(text).toContain("applies_to_plans");
    expect(text).toContain("applies_to_plan_variants");
    expect(text).toContain("applies_to_products");
    expect(text).toContain("applies_to_prices");
    expect(text).toContain("All four empty applies to everything");
    expect(text).toContain(
      "plans-only or plan-variants-only coupon gives nothing on contracts",
    );
    expect(text).toContain(
      "products-only or prices-only coupon gives nothing on legacy subscriptions",
    );
    expect(text).toContain("amount_off is at most their total");
    expect(text).toContain("drops the discount");
    expect(text).toContain("omit a list to leave it");
    expect(text).toContain(
      "contract.discount.coupon does not include these arrays",
    );
    expect(text).toContain("GET /v2/coupons/{id}/");
    expect(text).not.toContain("does not document applies_to_* yet");
    expect(text).toContain("wrongly mentions restrictions on the coupon");
    expect(text).toContain("none of the offer's prices is in scope");
    expect(text).toContain("status: error");
    expect(text).toContain("subscription_contract_scheduled_change.*");
    expect(text).toContain("subscription_contract_item.*");
    expect(text).toContain("customer_id");
    expect(text).toContain("subscription_contract.ended");
    expect(text).toContain("Hook-API-Version v2");
    expect(text).toContain("legacy_subscriptions_disabled");
    expect(text).toContain("subscription_managed_by_contract");
    expect(text).toContain("migrated_to_contract_id");
    expect(text).toContain("customer is neither created nor updated");
    expect(text).toContain("payment_processor checkout still works");
    expect(text).toContain("POST /v2/billing-runs/{id}/refund/");
    expect(text).toContain("refundable_amount");
    expect(text).toContain("refunded_amount");
    expect(text).toContain("leaves state succeeded");
    expect(text).toContain("do not resend immediately");
    expect(text).toContain("refund_pending");
    expect(text).toContain("partial_refund_not_supported");
    expect(text).toContain("Teya RPG only the whole amount");
    expect(text).toContain("execute_billing");
    expect(text).toContain("migrated_to_contract_item_id");
    expect(text).toContain("invalid_subscription_reference");
    expect(text).toContain("/v2/checkout-sessions/{token}/public/");
    expect(text).toContain("CVV 500");
    expect(text).toContain(
      "POST /payments/{uuid}/refund/ is one-off Payments only",
    );
    expect(text).toContain("not an array");
    expect(text).toContain("POST /transactions/{uuid}/refund/");
    expect(text).toContain("billing_run_charge");
    expect(text).toContain("apply_at=period_end");
    expect(text).toContain("future_effective_at_not_supported");
    expect(text).toContain("scheduled_change_exists");
    expect(text).toContain("scheduled_change_not_cancelable");
    expect(text).toContain("awaiting_payment");
    expect(text).toContain("retrying the run does not apply it");
    expect(text).toContain("apply_on_payment");
    expect(text).toContain("pending_change");
    expect(text).toContain("apply_on_payment_requires_invoice_now");
    expect(text).toContain("invalid_apply_at");
    expect(text).toContain(
      "preview token only validates an update with the same value",
    );
    expect(text).toContain("at most one billing period later");
    expect(text).toContain("operation=change_anchor");
    expect(text).toContain("Do not PATCH billing_anchor_at");
    expect(text).toContain("max 128, no commas");
    expect(text).toContain("contract_reference");
    expect(text).toContain("too late for subscription_contract.created");
    expect(text).toContain("sales_channel");
    expect(text).toContain("null or blank removes the channel");
    expect(text).toContain("service_entitlement_policy");
    expect(text).toContain("on_run_created | on_run_succeeded");
    expect(text).toContain(
      "does not include delivery_address, accounting_department, accounting_cost_center — do not send them",
    );
    expect(text).toContain("cancel_open_claims");
    expect(text).toContain("GET /v2/claim-rules/");
    expect(text).toContain("GET /v2/claim-templates/");
    expect(text).toContain("cancel-claim/");
    expect(text).toContain("change-claim/");
    expect(text).toContain("claim_cancelled_contract_closed");
    expect(text).toContain("invalid_claim_payor");
    expect(text).toContain("billing_run_in_combined_claim");
    expect(text).toContain("fallback_claim_open");
    expect(text).toContain("fallback_claim_paid");
    expect(text).toContain("claim_batch_open");
    expect(text).toContain("claim_batch_busy");
    expect(text).toContain("claim.run_amount");
    expect(text).toContain("subscription_contract_one_off_purchase.*");
    expect(text).toContain("payer_customer_reference");
    expect(text).toContain("POST /payments/{uuid}/cancel/");
    expect(text).toContain("claim_cancel_refused");
    expect(text).toContain("/plans/{planId}/");
    expect(text).toContain("every variant of that plan");
    expect(text).toContain("one_off_purchases on the contract is pending only");
    expect(text).toContain("one-off-purchases/");
    expect(text).toContain("No POST or DELETE");
    expect(text).toContain("pending_delivery_change");
    expect(text).toContain(
      "subscription_contract.changed fires when it is queued",
    );
    expect(text).toContain("update_item | add_item | remove_item");
    expect(text).toContain(
      "canceling one customer interval_change cancels the others",
    );
    expect(text).toContain("POST /v2/customer-portal-entries/");
    expect(text).toContain("POST /v2/customer-portal-sessions/");
    expect(text).toContain("Customer-Session");
    expect(text).toContain("self_service_unavailable");
    expect(text).toContain("Do not redact url or token");
    expect(text).toContain("not a seller-verified portal link");
    expect(text).toContain("On a shared key the session value wins");
    expect(text).toContain(
      "sending Askell-owned keys on PATCH metadata does nothing",
    );
  });

  test("encodes v1 promotion codes, keyless discount paths, and v2 card", () => {
    const text = buildServerInstructions(baseConfig);

    expect(text).toContain("v1 promotion codes are a separate system");
    expect(text).toContain("not Subscription.discount (0-100)");
    expect(text).toContain("apply-code does not discount the first charge");
    expect(text).toContain(
      "payment_method.token on POST /subscriptions/multi/",
    );
    expect(text).toContain("has_discount: false");
    expect(text).toContain("apiKeyKind none");
    expect(text).toContain(
      "treat subscription_token = Subscription.token as a secret",
    );
    expect(text).toContain("no Authorization header");
    expect(text).toContain("V2CustomerPaymentMethod.card");
    expect(text).toContain("Visa Electron is visa");
    expect(text).toContain("legacy_subscriptions_disabled still refuses add");
    expect(text).toContain("POST /subscriptions/quote/");
    expect(text).toContain("redemption count is unchanged");
    expect(text).toContain("use askell_mutate");
    expect(text).toContain("existing_discount");
    expect(text).toContain("applies_to_plan false");
    expect(text).toContain("half away from zero");
    expect(text).toContain("discount.id");
    expect(text).toContain("not an integer");
    expect(text).toContain("Plan-scoped code");
    expect(text).toContain("applies_to_plan_variants");
    expect(text).toContain("this plan or plan variant");
    expect(text).toContain(
      "quote's 400 sentence still names only applies_to_plans / applies_to_products",
    );
    expect(text).toContain("A coupon limited to other plans is refused");
  });
});
