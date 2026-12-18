import { describe, expect, test } from "bun:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";

import { PRODUCTION_API_BASE_URL, type AppConfig } from "./config.ts";
import { loadPublishedSkills } from "./skills.ts";
import { createServer } from "./server.ts";

const baseConfig: AppConfig = {
  askellEnv: "production",
  apiBaseUrl: PRODUCTION_API_BASE_URL,
  secretApiKey: "secret.key",
  responseMaxBytes: 131_072,
  mutationGate: "auto",
};

async function withSkillsClient<T>(
  run: (skills: SkillsClient) => Promise<T>,
): Promise<T> {
  const server = createServer(baseConfig, await loadPublishedSkills());
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "skills-check", version: "0.0.0" });
  await client.connect(clientTransport);
  const skills = new SkillsClient(client);

  try {
    return await run(skills);
  } finally {
    await client.close();
    await server.close();
  }
}

describe("published skills", () => {
  test("lists embedded skills and verifies every file", async () => {
    await withSkillsClient(async (skills) => {
      expect(skills.supported).toBe(true);

      const { skills: listed } = await skills.list();
      expect(listed.map((entry) => entry.frontmatter.name).sort()).toEqual([
        "askell-docs",
        "askell-mcp",
      ]);

      const { skill: docs } = await skills.get("skill://askell-docs/SKILL.md");
      expect(docs.frontmatter.name).toBe("askell-docs");

      for (const entry of listed) {
        if (entry.resources === "dynamic") {
          throw new Error(`${entry.uri} published dynamic resources`);
        }
        for (const file of entry.resources) {
          const read = await skills.read(entry, file.uri);
          expect(read.verified).toBe(true);
          expect(read.uri).toBe(file.uri);
        }
      }
    });
  });

  test("verified SKILL.md bodies still carry the latest spec traps", async () => {
    await withSkillsClient(async (skills) => {
      const { skills: listed } = await skills.list();
      const docs = listed.find(
        (entry) => entry.frontmatter.name === "askell-docs",
      );
      const mcp = listed.find(
        (entry) => entry.frontmatter.name === "askell-mcp",
      );
      if (!docs || !mcp) throw new Error("missing published skill");

      const docsFile = await skills.read(docs);
      const mcpFile = await skills.read(mcp);
      expect(docsFile.verified).toBe(true);
      expect(mcpFile.verified).toBe(true);

      const markdown = docsFile.body ?? "";
      expect(markdown).toContain("GET /v2/claim-rules/");
      expect(markdown).toContain("cancel-claim/");
      expect(markdown).toContain("billing_run_in_combined_claim");
      expect(markdown).toContain("fallback_claim_open");
      expect(markdown).toContain("fallback_claim_paid");
      expect(markdown).toContain("after_trial_final_amount");
      expect(markdown).toContain("invalid_claim_payor");
      expect(markdown).toContain("subscription_contract_one_off_purchase.*");
      expect(markdown).toContain("execute_billing");
      expect(markdown).toContain("migrated_to_contract_item_id");
      expect(markdown).toContain("promotion_terms_changed");
      expect(markdown).toContain("invalid_subscription_reference");
      expect(markdown).toContain("service_entitlement_policy");
      expect(markdown).toContain("POST /payments/{uuid}/cancel/");

      const mcpMarkdown = mcpFile.body ?? "";
      expect(mcpMarkdown).toContain("fallback_claim_open");
      expect(mcpMarkdown).toContain("fallback_claim_paid");
    });
  });
});
