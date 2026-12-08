import type { McpServer } from "@modelcontextprotocol/server";

import { getBundledSpec } from "../openapi/registry.ts";

export const WEBHOOK_EVENTS_DOC = `# Askell webhook events (reference)

Askell POSTs signed JSON to each URL you register. Verify \`Hook-HMAC\` before parsing.

Headers:
- Hook-HMAC: base64 HMAC-SHA512 of the **raw body** (secret = \`hmac_secret\` from webhook create)
- Hook-Event: event type (\`subscription.renewed\`, \`payment.changed\`, or a family wildcard \`subscription.*\`)
- Hook-API-Version: \`v1\` for plan/subscription/customer/checkout and one-off \`payment.*\`; \`v2\` for subscription_contract / billing_run / fulfillment_order and for \`payment.*\` of a billing-run charge

## Body shape

JSON body **is the event object**. It is **not** \`{ event, data }\`.

Upstream swagger used to document a dummy \`POST /your-webhook-url/\` with \`SubscriptionMultiLite\` (\`{ customer, subscriptions[] }\`). \`bun run specs\` strips that path.

Most inbound families are still undocumented in OpenAPI — this resource is the overlay. Exception: \`fulfillment_order.*\` body **is** \`V2FulfillmentOrder\` (same as \`GET /v2/fulfillment-orders/{id}/\`). Live https://docs.askell.is/en/api/webhooks.html lists that family (\`created\`, \`shipment_booked\`, \`fulfilled\`, \`cancelled\`).

Rare historical payloads used \`{ event, data, ref?, sender? }\`. If both \`event\` and \`data\` are objects, use \`data\`.

## Registering endpoints (v1 management API)

- GET/POST \`/webhooks/\` · GET/PUT/PATCH/DELETE \`/webhooks/{id}/\` (secret key). Live GET \`/webhooks/{id}/\` exists even if OpenAPI omits it.
- Create body: \`{ url, event }\` (\`event\` may be a specific type or a family wildcard like \`payment.*\`)
- Askell returns plaintext \`hmac_secret\` on list, get, and create (it is re-readable, not create-only), plus \`hmac_digest\` (typically \`SHA512\`)
- MCP tool output redacts \`hmac_secret\` to \`<redacted len=N>\`. Do not treat that placeholder as the real secret. Copy the secret from the Askell dashboard or a direct API call outside MCP.

Tools: \`askell_list_webhooks\`, \`askell_call\` (GET), \`askell_mutate\` (POST/PUT/PATCH/DELETE).

## Event families and payload fields

Live REST \`Subscription\` objects have extra fields the OpenAPI schema omits. Webhook bodies differ slightly from GET \`/subscriptions/\` (notably \`last_billing_log\` vs \`billing_logs[]\`).

### subscription.* (v1)
\`subscription.created\`, \`subscription.changed\`, \`subscription.renewed\`

\`id\`, \`plan\` (no \`payment_processor\` / membership-card / wallet-pass fields), \`customer\` (numeric id), \`customer_reference\`, \`trial_end\`, \`start_date\`, \`ended_at\`, \`reference\`, \`active\`, \`meta\` (JSON **string**, often \`"{}"\`), \`description\`, \`active_until\`, \`is_on_trial\`, \`token\`, \`is_failing\`, \`last_billing_log\` (single object or null — not \`billing_logs[]\`), \`delivery_address\`, \`amount\`. Live cancel/change events also send \`cancelled\`, \`cancel_date\`, \`has_payment_plan\`, \`payment_plan_info\`. Sandbox GET (including \`type=light\`) also returns \`billing_managed_by\` (\`subscription_contract\` or \`legacy_subscription\`), \`migrated_to_contract_id\`, \`migrated_to_contract_item_id\`, and \`migration_effective_at\`. OpenAPI \`Subscription\` omits them. The subscriptions page's light-field list omits them too.

V2 migration: \`subscription.*\` is **not** aliased onto the new contract (payload is \`SubscriptionContract\`). \`subscription.canceled\` is not sent merely because billing moved to a V2 contract.

### subscription_contract.* (v2)
\`created\`, \`changed\`, \`renewed\`, \`migrated\`. Live https://docs.askell.is/en/api/webhooks.html also names \`activated\`, \`paused\`, \`resumed\`, \`canceled\`, \`ended\`.

A scheduled cancellation sends \`subscription_contract.ended\`, not \`canceled\`, even though \`state\` becomes \`canceled\`. \`canceled\` is only an immediate cancel. \`changed\` often arrives next to the more specific event.

Except \`migrated\`, the body is the contract as GET \`/v2/subscription-contracts/{id}/\` returns it (\`V2SubscriptionContract\`). \`customer\` is an object; the numeric id is \`customer_id\`. The page also puts \`reference\` and \`scheduled_changes\` on that body, and a pending item change on item \`scheduled_change\` (the example JSON omits \`scheduled_changes\`; the following paragraph names it). The example includes \`legacy_source_mappings\`, which OpenAPI does not list. Sandbox GET also returns \`delivery_address\`, \`accounting_department\`, \`accounting_cost_center\`, \`contract_version\`, \`default_proration_behavior\`, and \`electronic_only\`, which \`V2SubscriptionContract\` omits. The first three are still not in \`V2SubscriptionContractPatch\` — do not send them.

The GET body also includes \`payer\` (a customer object, or \`null\` when the customer pays — https://docs.askell.is/en/api/subscription_contracts_v2.html), \`service_entitlement_policy\` (\`on_run_created\` | \`on_run_succeeded\`), \`sales_channel\` (reference) / \`sales_channel_id\`, \`one_off_purchases\` (pending only; \`billed\` / \`canceled\` / \`failed\` are \`GET /v2/subscription-contracts/{id}/one-off-purchases/\`), and \`pending_delivery_change\`. \`subscription_contract.changed\` also fires when that delivery change is queued, canceled, or applied. \`pending_delivery_change\` is a customer subscription-page address or shipping change made after the next order's edit cutoff, applied to the order after that one (\`null\` when there is none). \`state\`: \`pending\` | \`applied\` | \`canceled\` | \`superseded\` (the property description only names \`pending\` and \`superseded\`). \`warning_code\`: \`option_inactive\` | \`not_covered\` | \`location_gone\`, or empty. It becomes \`delivery_address\` and \`shipping_selection\` once the next order is placed.

\`migrated\` is not the whole contract, and \`customer\` there is a numeric id. Fields: \`id\` / \`subscription_contract_id\` (same value), \`migration_batch_id\`, \`customer\`, \`customer_reference\`, \`billing_managed_by\`, \`migration_effective_at\`, \`legacy_subscription_ids\`, \`legacy_source_mappings\`.

\`subscription_contract_scheduled_change.*\`, \`subscription_contract_item.*\`, and \`subscription_contract_one_off_purchase.*\` are not included in this family.

### subscription_contract_item.* (v2)
Not covered by \`subscription_contract.*\`. Register \`subscription_contract_item.*\` or \`subscription_contract_item.entitlement_changed\`.

Sent when an item's entitlement changes (\`service_active\` / \`service_state\`, \`entitled_until\`, quantity, or product). \`id\` and \`contract_item_id\` are the item id. Also \`subscription_contract_id\`, numeric \`customer\`, \`customer_reference\`, \`changed_fields\`, and \`previous\` (entitlement fields before the change).

### subscription_contract_scheduled_change.* (v2)
Not covered by \`subscription_contract.*\`. Register \`subscription_contract_scheduled_change.*\` or a specific event.

\`subscription_contract_scheduled_change.created\` — item change scheduled for the next renewal (\`apply_at=period_end\`). \`subscription_contract_scheduled_change.applied\` — applied when that renewal's billing run is created. \`subscription_contract_scheduled_change.canceled\` — canceled via the API, or automatically when the item is removed or the contract is canceled.

Payload is the scheduled change (same shape as \`scheduled_changes[]\`) plus \`subscription_contract_id\`, \`customer\` (numeric id), \`customer_reference\`. \`operation\` is \`update_item\` | \`add_item\` | \`remove_item\`. \`add_item\` has \`contract_item\` null until the renewal creates the item; \`remove_item\` has \`price\` null and \`product\` set to the item's. \`state\` is \`scheduled\` | \`applied\` | \`canceled\` | \`failed\`. \`failure_code\` explains a failed change; \`group_failed\` means another change in the same \`group\` failed. \`group\` ties changes made at once; the renewal applies the group whole or fails it whole. \`interval_change\` marks a move to another billing interval; a customer's frequency switch is one such change per recurring item, and canceling one cancels the others. \`actor_type\` is \`customer:portal\`, \`dashboard:user\`, or \`api-v2:user\`. \`applied_at\`, \`applied_change_id\`, and \`billing_run_id\` are set only on \`applied\`. \`canceled_at\` is set only on \`canceled\`.

### subscription_contract_one_off_purchase.* (v2)
Not covered by \`subscription_contract.*\`. Register \`subscription_contract_one_off_purchase.*\` or a specific event. Live https://docs.askell.is/en/api/webhooks.html.

\`subscription_contract_one_off_purchase.created\` — a one-off product was added to an upcoming order (nothing is charged yet). \`subscription_contract_one_off_purchase.canceled\` — removed, or the contract was canceled before billing (\`cancel_reason\` \`requested\` when someone removed it). \`subscription_contract_one_off_purchase.billed\` — the renewal run that bills the order succeeded. \`subscription_contract_one_off_purchase.failed\` — the order's payment failed for good, or the product could not be billed (\`failure_code\` \`payment_failed\` | \`price_inactive\` | \`price_not_offered\`); it is not billed again.

Payload: \`id\` (the purchase, not the contract), \`state\` (\`pending\` | \`billed\` | \`canceled\` | \`failed\`), \`scheduled_for\`, \`price_id\` / \`price\` / \`product\`, \`quantity\`, \`actor_type\` (\`customer:portal\` when the customer added it), \`group\`, \`billing_run_id\` / \`billing_run_line_id\` (null until the run exists), \`failure_code\`, \`cancel_reason\`, \`billed_at\` / \`canceled_at\`, \`subscription_contract_id\`, numeric \`customer\`, \`customer_reference\`.

### billing_run.* (v2)
\`created\`, \`changed\`, \`succeeded\`, \`failed\`, \`retry\`

Body matches \`V2BillingRun\`: \`contract_id\` (not \`contract\`), \`customer_id\`, \`payer\` (customer object: the contract's payer when the run was created, otherwise the customer; a later payer change does not rewrite it), \`period_start_at\`, \`period_end_at\`, \`state\`, amounts, \`refunded_amount\`, \`refundable_amount\`, \`claim\` (\`V2Claim\` or null), \`claim_batch\` (set while a combined claim is not issued yet, otherwise null; \`claim\` is null until then), \`attempt_count\`, \`max_attempts\`, \`next_retry_at\`, \`last_attempt_at\`, \`transaction_id\`, \`transaction_uuid\`, \`transaction_external_reference\` (null when no transaction exists or while a bank claim is unpaid), \`lines\`, \`attempts\`. Live page \`state\` values: \`scheduled\`, \`processing\`, \`retry_scheduled\`, \`pending_external\`, \`succeeded\`, \`failed_terminal\`, \`canceled\`, \`voided\`, \`refunded\`. OpenAPI leaves \`state\` an unconstrained string. Sandbox list items and the live webhook example also include \`run_type\`, \`billing_date\`, \`due_at\`, and \`source_contract_change_id\`, which \`V2BillingRun\` omits. A combined claim (\`claim.combined\`, claim rule \`combine_claims\`) has \`claim.amount\` as the sum of shares and \`claim.run_amount\` as this run's share.

Bank claim cancellation (\`POST /v2/billing-runs/{id}/cancel-claim/\`): on an **active** contract the run moves to \`failed_terminal\` (\`fail_code: claim_cancelled\`) and sends \`billing_run.failed\` + \`payment.changed\` (running the account's failure emails and failure policy). On a **canceled or ended** contract the run moves to \`canceled\` (\`metadata.cancellation.reason: claim_cancelled_contract_closed\`) and sends \`billing_run.changed\` + \`payment.changed\` without failure emails or failure policy. On a combined claim this removes **this** run (the claim amount drops by \`run_amount\`; the last run cancels the claim). Dashboard Cancel claim on a combined claim cancels every run. \`202\` on a claim of its own means the bank cancelled and Askell has not read it back. \`202\` on a combined claim can also mean the bank has not answered: the run stays \`pending_external\` inside the claim. Do not resend. \`409\` \`claim_batch_busy\` means retry in a minute. Immediate contract cancellation (\`cancel_open_claims: true\`, default) cancels open claims for unserved periods in the background (\`metadata.claim_cancellation\`) and, on a combined claim, removes this run's share the same way.

Refunding a succeeded run (\`POST /v2/billing-runs/{id}/refund/\`, optional \`amount\`; omit it to refund \`refundable_amount\`) sends \`billing_run.changed\`, not a new event type. A partial refund leaves \`state\` \`succeeded\` and sets \`refunded_amount\`. \`state\` becomes \`refunded\` only when the whole charge is refunded. A \`202\` means the refund is not on the returned run yet, which is still \`succeeded\` — that is not the same as a partial refund, which is a \`200\` that stays \`succeeded\`.

### customer.* (v1)
\`created\`, \`changed\` — same shape as GET \`/customers/{ref}/\` (\`id\`, names, \`email\`, \`phone\`, \`customer_reference\`, address fields, \`payment_method[]\`).

### payment.*
\`created\`, \`changed\`, \`retry\`. One registration receives both shapes. Tell them apart with \`Hook-API-Version\`, or with \`subscription_contract_id\` (only on a billing-run charge).

One-off Payment (\`Hook-API-Version: v1\`): \`uuid\`, \`amount\`, \`refunded_amount\`, \`currency\`, \`description\`, \`reference\`, \`state\` (\`pending\` | \`settled\` | \`failed\` | \`retrying\` | \`refunded\` | \`canceled\`), \`created_at\`, \`updated_at\`, \`transactions[]\`. A partial refund leaves \`state\` \`settled\`. Cancelling an unpaid Payment (\`POST /payments/{uuid}/cancel/\`, or via dashboard/bank) moves \`state\` to \`canceled\` and sends \`payment.changed\` (a \`202\` from \`cancel/\` means the bank cancelled the claim and \`payment.changed\` follows shortly).

Billing-run charge (\`Hook-API-Version: v2\`): a flat transaction, no \`transactions[]\`. \`uuid\` (transaction id), \`amount\`, \`currency\`, \`description\`, \`reference\` (processor reference), \`state\` (\`initial\` | \`pending\` | \`settled\` | \`failed\` | \`canceled\` | \`refunded\`), \`fail_code\`, \`refund_code\`, \`cancel_code\`, \`payment_method\` (numeric id), \`claim\`, \`claim_batch\`, \`billing_run_id\`, \`billing_run_attempt_id\`, \`subscription_contract_id\`, \`customer\`, \`customer_reference\`, \`payer\` (numeric id), \`payer_reference\`, \`legacy_subscription_ids\`. \`payer\` / \`payer_reference\` are who the run was billed to when it was created (the contract's payer, otherwise the customer) — a number here, not the customer object on \`billing_run.*\`. \`payment.created\` when an attempt opens a transaction (a claim charge carries \`claim\` null until the claim is issued), \`payment.changed\` when the charge succeeds, fails permanently, is cancelled (including \`cancel-claim/\`), or waits on the processor, \`payment.retry\` when another attempt is scheduled. While a combined claim is unissued, \`claim\` is null and \`claim_batch\` is set. A \`payment.retry\` with no transaction has null \`uuid\`, \`reference\`, \`created_at\`, \`updated_at\`, \`payment_method\`, and codes; \`amount\` / \`currency\` come from the run, and \`state\` is the run's state (for example \`retry_scheduled\`).

That \`uuid\` is a billing-run charge, not a Payment. Do not \`POST /payments/{uuid}/refund/\` or \`POST /transactions/{uuid}/refund/\` — both return 400 \`billing_run_charge\` and \`billing_run_id\` names the run. Refund with \`POST /v2/billing-runs/{billingRunId}/refund/\`. A settled subscription transaction that is not a billing-run charge uses \`POST /transactions/{uuid}/refund/\` (optional \`amount\`). One-off Payments use \`POST /payments/{uuid}/refund/\`.

### checkout.* (v1)
\`created\`, \`changed\` — \`token\`, \`checkout_url\`, \`status\`.

### fulfillment_order.* (v2)
Live https://docs.askell.is/en/api/webhooks.html names \`fulfillment_order.created\` (after payment succeeds), \`fulfillment_order.shipment_booked\` (tracking is available; the payload also has \`shipment_id\` pointing at that entry in \`fulfillments[]\`), \`fulfillment_order.fulfilled\`, and \`fulfillment_order.cancelled\`. Swagger operation text only names \`fulfilled\` and \`cancelled\`. Do not invent \`changed\`.

Body = \`V2FulfillmentOrder\` = \`GET /v2/fulfillment-orders/{fulfillmentOrderId}/\` (list items are the same object). Physical order from a paid billing run (\`billing_run_id\`; at most one order per run). \`delivery_address\` is a snapshot (later contract address edits do not change it). \`shipping_selection\` is the checkout snapshot. \`fulfillments[]\` are booked shipments (empty until booked / if no shipping providers). Status: \`open\` | \`partially_fulfilled\` | \`fulfilled\` | \`cancelled\`. External carrier with no Askell integration: shipment \`handler\` is \`""\` — read \`carrier\`.

Register \`fulfillment_order.*\` on \`POST /webhooks/\`. REST backfill: \`GET /v2/fulfillment-orders/?updated_since=\` (secret; newest first; \`403\` if the account has no subscription contracts or shipping is disabled). Mutate via \`askell_mutate\`: \`POST /v2/fulfillment-orders/{id}/fulfill/\` (optional body) and \`POST .../cancel/\` (no body). Both idempotent \`200\` if already in that state (webhook/email not replayed). \`409\` codes: \`order_cancelled\`, \`order_fulfilled\`, \`booking_in_progress\`.
`;

export function registerResources(server: McpServer): void {
  server.registerResource(
    "openapi-v1",
    "askell://spec/v1",
    {
      title: "Askell OpenAPI v1",
      description: "Bundled OpenAPI 3 spec for Askell API v1",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "askell://spec/v1",
          mimeType: "application/json",
          text: JSON.stringify(getBundledSpec("v1"), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    "openapi-v2",
    "askell://spec/v2",
    {
      title: "Askell OpenAPI v2",
      description:
        "Bundled OpenAPI 3 spec for Askell Subscription Contracts V2",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "askell://spec/v2",
          mimeType: "application/json",
          text: JSON.stringify(getBundledSpec("v2"), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    "webhook-events",
    "askell://docs/webhook-events",
    {
      title: "Askell webhook events",
      description:
        "Inbound webhook events, payload shapes, HMAC, and /webhooks/ management",
      mimeType: "text/markdown",
    },
    async () => ({
      contents: [
        {
          uri: "askell://docs/webhook-events",
          mimeType: "text/markdown",
          text: WEBHOOK_EVENTS_DOC,
        },
      ],
    }),
  );
}
