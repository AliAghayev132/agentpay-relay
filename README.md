# AgentPay Relay

**Agent-to-agent payments on HSK Chain through HSP — with a spending policy and a human in the loop.**

Built for the **HSK Chain Horizon Hackathon · Seoul**, track **Agent Payments & A2A Settlement (HSP)**.

![Dashboard](docs/demo/final.png)

## What it does

Two AI agents trade a service, and HSP settles the payment between them:

1. **Seller agent** sells paid services over HTTP. An unpaid request gets **`402 Payment Required`** with x402-style terms: price in USD, `pay_to`, and the HSP `merchant_name`.
2. **Buyer agent** receives a task and a budget. It reads the 402 terms and checks them against its **spending policy**: per-payment cap, daily budget and payee allow-list. Then it drives the HSP Agentic Payment flow:
   `get_chain_config → create_order (x402 v2 cart mandate) → prepare_payment`
3. **You approve, twice**, as the HSP guide requires. First you review the recipient, payer and `token_total_raw` and **sign the returned EIP-712 data in your own wallet**. The relay never holds the payer key. Then you approve submission. Between the two steps the relay calls `finalize_payment`, and after the second it calls `submit_payment`.
4. The buyer polls `query_payment` until the payment reaches `payment-safe` or `payment-finalized`. It then retries the request with the HSP `flow_id`.
5. **The seller verifies the payment itself.** Before releasing the resource it calls `query_payment` and checks three things: the status is safe or finalized, `attribution_verified` is true, and the payment went to its own address. Each flow id unlocks the resource exactly once; a replay gets `409`.
6. Optionally, a receipt is written to the **`AgentPayReceipts`** contract on HSK Chain. The contract also enforces a **per-agent daily cap on-chain**.

```
 Buyer agent ──GET /run──▶ Seller agent
      ◀──── 402 terms ────┘
      │ policy check
      ├─▶ HSP: create_order ▶ prepare_payment
      │        ◀── eip712 + token_total_raw
  [human] reviews & signs in wallet  (checkpoint 1)
      ├─▶ HSP: finalize_payment
  [human] approves submission        (checkpoint 2)
      ├─▶ HSP: submit_payment ▶ query_payment … payment-safe
      ├──GET /run + flow_id──▶ Seller ─▶ HSP: query_payment (verify + attribution)
      ◀──────── paid result ───┘
      └─▶ AgentPayReceipts.recordReceipt()  (HSK Chain, optional)
```

## Repository layout

| Path | What |
|---|---|
| `server/src/hsp/mcpClient.ts` | Live client for the HSP Agentic Payment MCP server (Streamable HTTP). It resolves the eight tools from the live tool list, refuses to run if any is missing, and maps arguments onto each tool's own input schema. |
| `server/src/hsp/mockClient.ts` | Offline HSP simulator, used for development and the demo video. It follows the same call sequence and status progression and flags every response `mock: true`. |
| `server/src/agents/buyer.ts` | Buyer agent: the state machine with both human checkpoints, quote-expiry re-prepare, polling and redemption. |
| `server/src/agents/seller.ts` | Seller agent: 402 terms, payment verification, replay protection and LLM-generated output. |
| `server/src/agents/policy.ts` | Spending policy: per-payment cap, daily budget, payee allow-list. |
| `web/` | React dashboard: live timeline, approval panels, browser-wallet EIP-712 signing (`eth_signTypedData_v4`). |
| `contracts/` | `AgentPayReceipts.sol`: on-chain receipt ledger with a per-payer daily cap. Hardhat tests and deploy scripts for HSK testnet and mainnet. |

## Run it

```bash
npm run setup
cp .env.example server/.env    # defaults to HSP_MODE=mock
npm run build && npm start     # http://localhost:8787
npm test                       # agent flow tests + contract tests
```

In **mock mode**, click **"Use dev wallet (mock)"**. This creates a throwaway in-browser key with no funds. Then give the buyer agent a task.

### Live mode (HSP QA)

Live mode follows the official *HSP Agentic Payment — Setup and Execution Guide*:

1. Send the public egress IP of the machine running the server to HSP for QA allowlisting, and wait for confirmation.
2. Set `HSP_MODE=live`, `MERCHANT_NAME=<team name>` and `SELLER_PAY_TO=<your receiving address>`.
3. Connect a browser wallet (MetaMask, OKX, Rabby…) as the payer. Fund it with the token returned by `get_chain_config`, for example Circle test USDC on Sepolia (`0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`). Complete any token approval it requires. Per the guide, these preparation steps are done manually by the team and never by the agent.

> **Status:** the full flow is implemented and tested end to end against the mock gateway, and the live MCP client is written against the guide. The live QA run needs the IP allowlist above, which was still pending when the demo was recorded. The demo video uses mock mode and is labelled as such.

### Contract

```bash
cd contracts
DEPLOYER_PRIVATE_KEY=0x… npm run deploy:hsk-testnet   # chain 133, https://testnet.hsk.xyz
DEPLOYER_PRIVATE_KEY=0x… npm run deploy:hsk-mainnet   # chain 177, https://mainnet.hsk.xyz
```

Then set `RECEIPTS_CONTRACT`, `RECEIPTS_RPC` and `RECORDER_PRIVATE_KEY` in `server/.env`. The recorder must be a dedicated relay account that only pays gas, never the payer wallet. Authorise it with `setRecorder(recorder, true)`.

## Safety choices

- The relay never sees the payer's private key. Signing happens in the user's wallet, over exactly the `eip712` object HSP returned.
- There are two explicit human approvals, before signing and before submission, each showing recipient, payer and `token_total_raw`.
- Before signing, the relay checks quote expiry; if the quote has expired it re-prepares, and an old signature is never reused.
- The relay never creates a duplicate order to recover from a slow status. It keeps polling the same `flow_id` and `payment_request_id`.
- The seller trusts only its own `query_payment` check, never a claim from the buyer.

## Demo

[Watch the demo video (32 s, mock mode)](docs/demo/agentpay-relay-demo.mp4)

## License

MIT
