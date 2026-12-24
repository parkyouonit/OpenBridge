import type { BridgeBackendChain, BridgeTransactionStatus } from '../src/lib/stargateBackend'
import type { LayerAsset } from '../src/lib/layerDirectory'
export function fetchBridgeChains(): Promise<{source:string; chains:BridgeBackendChain[]; assets:LayerAsset[]}>
export function registry(): Promise<{metadata:unknown;activity:unknown;fetchedAt:number;sources:{metadata:string}}>
export function fetchLayerZeroTransaction(hash:string):Promise<BridgeTransactionStatus>
