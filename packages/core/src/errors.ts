export type TezgahErrorCode =
  | 'INVALID_AMOUNT'       // not a positive Stellar amount (at most 7 decimals, at most int64 max)
  | 'INVALID_ORDER_ID'     // outside uint64
  | 'INVALID_ADDRESS'      // the merchant is not a G… public key
  | 'INVALID_HORIZON_URL'  // not an http(s) URL
  | 'INVALID_TTL'          // ttlSeconds is not a positive safe integer
  | 'WRONG_NETWORK'        // the Horizon root's network_passphrase is not testnet
  | 'HORIZON_UNAVAILABLE'; // network error, timeout, non-2xx response or malformed JSON

// The only error the public API throws.
export class TezgahError extends Error {
  readonly code: TezgahErrorCode;

  constructor(code: TezgahErrorCode, message: string) {
    super(message);
    this.name = 'TezgahError';
    this.code = code;
  }
}
