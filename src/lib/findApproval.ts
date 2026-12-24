import { encodeAbiParameters, keccak256, parseAbiItem, parseUnits, type Address, type PublicClient } from 'viem'
import type { RecordItem } from './zetaHistory'
export async function findSubmittedApproval(c: PublicClient, r: RecordItem, router: Address, decimals: number) {
  if (
    !r.route ||
    r.kind !== 'approve' ||
    r.tx ||
    !r.callDigest ||
    !r.token ||
    !['signing', 'unknown'].includes(r.source) ||
    Date.now() - r.time > 3600000 ||
    r.time > Date.now() + 30000
  )
    return
  if (Number(r.route.source.chainId) !== (await c.getChainId())) return
  const tip = await c.getBlockNumber()
  const logs = await c.getLogs({
    address: r.token as Address,
    event: parseAbiItem('event Approval(address indexed owner, address indexed spender, uint256 value)'),
    args: { owner: r.sender as Address, spender: router },
    fromBlock: tip > 500n ? tip - 500n : 0n,
    toBlock: tip,
    strict: true,
  })
  const hits = logs.filter((l) => !l.removed && l.args.value === parseUnits(r.amount, decimals))
  if (hits.length !== 1) return
  const log = hits[0]
  const [tx, block, receipt] = await Promise.all([
    c.getTransaction({ hash: log.transactionHash }),
    c.getBlock({ blockHash: log.blockHash }),
    c.getTransactionReceipt({ hash: log.transactionHash }),
  ])
  if (
    receipt.status !== 'success' ||
    tx.hash !== log.transactionHash ||
    tx.blockHash !== log.blockHash ||
    receipt.blockHash !== log.blockHash ||
    Number(block.timestamp) * 1000 < r.time - 15000 ||
    tx.from.toLowerCase() !== r.sender.toLowerCase() ||
    tx.to?.toLowerCase() !== r.token.toLowerCase() ||
    tx.value !== 0n
  )
    return
  if (
    keccak256(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'bytes' }, { type: 'uint256' }],
        [tx.to, tx.input, tx.value],
      ),
    ) !== r.callDigest
  )
    return
  return tx.hash
}
