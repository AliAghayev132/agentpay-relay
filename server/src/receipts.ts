import { Contract, JsonRpcProvider, Wallet, keccak256, toUtf8Bytes, zeroPadValue, isHexString } from 'ethers'
import abi from './receipts.abi.json' with { type: 'json' }

/**
 * Optional: after a payment reaches payment-safe, write a receipt to the
 * AgentPayReceipts contract on HSK Chain. Enabled only when RECEIPTS_CONTRACT,
 * RECEIPTS_RPC and RECORDER_PRIVATE_KEY are set; the recorder key belongs to
 * a dedicated relay account (never the user's payer wallet) and needs only
 * gas, no payment funds.
 */
export function receiptRecorder() {
  const { RECEIPTS_CONTRACT, RECEIPTS_RPC, RECORDER_PRIVATE_KEY } = process.env
  if (!RECEIPTS_CONTRACT || !RECEIPTS_RPC || !RECORDER_PRIVATE_KEY) return null
  const signer = new Wallet(RECORDER_PRIVATE_KEY, new JsonRpcProvider(RECEIPTS_RPC))
  const contract = new Contract(RECEIPTS_CONTRACT, abi, signer)
  return async (r: { flowId: string; payer: string; payee: string; amountRaw: string; txHash?: string; merchantName: string }) => {
    const settlement = r.txHash && isHexString(r.txHash, 32) ? r.txHash : r.txHash ? keccak256(toUtf8Bytes(r.txHash)) : zeroPadValue('0x', 32)
    const tx = await contract.recordReceipt(r.flowId, r.payer, r.payee, BigInt(r.amountRaw), settlement, r.merchantName)
    const mined = await tx.wait()
    return mined?.hash as string
  }
}
