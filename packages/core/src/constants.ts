// Testnet only: the network, the asset and its issuer are fixed, not settings.
export const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
export const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const USDC_CODE = 'USDC';
// Circle's testnet USDC issuer, confirmed on Horizon.
export const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
// The canonical asset string used in Payment.asset.
export const USDC_ASSET = `${USDC_CODE}:${USDC_ISSUER}`;
// How long an order accepts payments: 15 minutes, measured in ledger time.
export const DEFAULT_TTL_SECONDS = 900;
// Poll interval while any watched order is open.
export const POLL_INTERVAL_MS = 5_000;
// Poll interval while every watched order is final.
export const IDLE_POLL_INTERVAL_MS = 30_000;
