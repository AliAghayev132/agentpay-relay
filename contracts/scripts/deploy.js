const hre = require('hardhat')

async function main() {
  const [deployer] = await hre.ethers.getSigners()
  console.log(`Deploying AgentPayReceipts from ${deployer.address} on ${hre.network.name}`)
  const c = await hre.ethers.deployContract('AgentPayReceipts')
  await c.waitForDeployment()
  console.log(`AgentPayReceipts: ${await c.getAddress()}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
