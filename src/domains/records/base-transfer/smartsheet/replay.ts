import { hash, canonical } from '../format'

/** A lost response or a repeated upload selects the same retained review. */
export function smartsheetReviewId(principalId:string,checksum:string):string {
 const alphabet='0123456789ABCDEFGHJKMNPQRSTVWXYZ'
 let value=BigInt('0x'+hash(canonical(['smartsheet',principalId,checksum])).slice(0,32)),id=''
 for(let index=0;index<26;index++){id=alphabet[Number(value&31n)]+id;value>>=5n}
 return id
}
