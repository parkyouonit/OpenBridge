import type { HistoryRow } from './bridgeHistorySync'

function sameAddress(a: string, b: string) {
  return a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b
}

export function myRecords(rows: HistoryRow[], addresses: (string | undefined)[]) {
  return rows.filter(row => {
    const address = row.protocol === 'ccip' || row.protocol === 'lifi' || row.protocol === 'layerzero'
      ? row.record.sender : row.record.account
    return !!address && addresses.some(a => !!a && sameAddress(address, a))
  })
}
