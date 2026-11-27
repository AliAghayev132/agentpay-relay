const { expect } = require('chai')
const { ethers } = require('hardhat')

describe('AgentPayReceipts', () => {
  async function deploy() {
    const [owner, relayer, payer, payee, stranger] = await ethers.getSigners()
    const c = await ethers.deployContract('AgentPayReceipts')
    await c.setRecorder(relayer.address, true)
    return { c, owner, relayer, payer, payee, stranger }
  }
  const TX = ethers.keccak256(ethers.toUtf8Bytes('settlement'))

  it('records a receipt and emits an event', async () => {
    const { c, relayer, payer, payee } = await deploy()
    await expect(c.connect(relayer).recordReceipt('flow_1', payer.address, payee.address, 500000n, TX, 'CoreStudio'))
      .to.emit(c, 'ReceiptRecorded')
    const r = await c.getReceipt('flow_1')
    expect(r.payer).to.equal(payer.address)
    expect(r.amountRaw).to.equal(500000n)
    expect(r.merchantName).to.equal('CoreStudio')
    expect(await c.receiptCount()).to.equal(1n)
  })

  it('rejects the same flow twice', async () => {
    const { c, relayer, payer, payee } = await deploy()
    await c.connect(relayer).recordReceipt('flow_1', payer.address, payee.address, 1n, TX, 'CoreStudio')
    await expect(c.connect(relayer).recordReceipt('flow_1', payer.address, payee.address, 1n, TX, 'CoreStudio'))
      .to.be.revertedWithCustomError(c, 'AlreadyRecorded')
  })

  it('enforces the per-payer daily cap', async () => {
    const { c, relayer, payer, payee } = await deploy()
    await c.setDailyCap(payer.address, 1_000_000n)
    await c.connect(relayer).recordReceipt('a', payer.address, payee.address, 600000n, TX, 'CoreStudio')
    expect(await c.remainingToday(payer.address)).to.equal(400000n)
    await expect(c.connect(relayer).recordReceipt('b', payer.address, payee.address, 500000n, TX, 'CoreStudio'))
      .to.be.revertedWithCustomError(c, 'DailyCapExceeded')
  })

  it('only lets recorders write and only the owner configure', async () => {
    const { c, stranger, payer, payee } = await deploy()
    await expect(c.connect(stranger).recordReceipt('x', payer.address, payee.address, 1n, TX, 'CoreStudio'))
      .to.be.revertedWithCustomError(c, 'NotRecorder')
    await expect(c.connect(stranger).setDailyCap(payer.address, 1n)).to.be.revertedWithCustomError(c, 'NotOwner')
  })

  it('rejects empty or zero receipts', async () => {
    const { c, relayer, payer, payee } = await deploy()
    await expect(c.connect(relayer).recordReceipt('', payer.address, payee.address, 1n, TX, 'CoreStudio'))
      .to.be.revertedWithCustomError(c, 'InvalidReceipt')
    await expect(c.connect(relayer).recordReceipt('y', payer.address, payee.address, 0n, TX, 'CoreStudio'))
      .to.be.revertedWithCustomError(c, 'InvalidReceipt')
  })
})
