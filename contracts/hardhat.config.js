require('@nomicfoundation/hardhat-toolbox')

const accounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : []

/** HSK Chain RPC URLs: check docs.hashkeychain.net before deploying. */
module.exports = {
  solidity: { version: '0.8.24', settings: { optimizer: { enabled: true, runs: 200 } } },
  networks: {
    hskTestnet: { url: process.env.HSK_TESTNET_RPC ?? 'https://testnet.hsk.xyz', chainId: 133, accounts },
    hskMainnet: { url: process.env.HSK_MAINNET_RPC ?? 'https://mainnet.hsk.xyz', chainId: 177, accounts },
    sepolia: { url: process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com', chainId: 11155111, accounts },
  },
}

// Offline-friendly: compile with the npm `solc` (solcjs) build instead of
// downloading a native compiler, so tests run in restricted CI sandboxes too.
const { subtask } = require('hardhat/config')
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require('hardhat/builtin-tasks/task-names')
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, _hre, runSuper) => {
  if (args.solcVersion === '0.8.24') {
    return { compilerPath: require.resolve('solc/soljson.js'), isSolcJs: true, version: args.solcVersion, longVersion: require('solc/package.json').version }
  }
  return runSuper()
})
