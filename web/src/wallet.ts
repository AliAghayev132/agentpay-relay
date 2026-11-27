import { Wallet } from 'ethers'

export interface Eip712 {
  domain: Record<string, unknown>
  types: Record<string, Array<{ name: string; type: string }>>
  primaryType: string
  message: Record<string, unknown>
}

export interface Signer {
  kind: 'injected' | 'dev'
  address: string
  signTypedData(data: Eip712): Promise<string>
}

const DOMAIN_FIELDS: Array<[string, string]> = [
  ['name', 'string'],
  ['version', 'string'],
  ['chainId', 'uint256'],
  ['verifyingContract', 'address'],
  ['salt', 'bytes32'],
]

/** Browser wallet (MetaMask, OKX, Rabby…): signs exactly the returned eip712 data. */
export async function connectInjected(): Promise<Signer> {
  const eth = (window as any).ethereum
  if (!eth) throw new Error('No browser wallet found. Install MetaMask or another EIP-1193 wallet.')
  const [address] = await eth.request({ method: 'eth_requestAccounts' })
  return {
    kind: 'injected',
    address,
    async signTypedData(data) {
      const types = {
        EIP712Domain: DOMAIN_FIELDS.filter(([k]) => k in data.domain).map(([name, type]) => ({ name, type })),
        ...data.types,
      }
      const payload = JSON.stringify({ domain: data.domain, types, primaryType: data.primaryType, message: data.message })
      return eth.request({ method: 'eth_signTypedData_v4', params: [address, payload] })
    },
  }
}

/**
 * Throwaway in-browser key for MOCK mode only (demo video, local dev). It
 * holds no funds and is regenerated on every page load; the dashboard
 * refuses to offer it when the server runs against the live HSP gateway.
 */
export function devWallet(): Signer {
  const w = Wallet.createRandom()
  return {
    kind: 'dev',
    address: w.address,
    signTypedData(data) {
      const { EIP712Domain, ...types } = data.types as any
      return w.signTypedData(data.domain as any, types, data.message)
    },
  }
}
