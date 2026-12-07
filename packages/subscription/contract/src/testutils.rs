//! Test-only ledger helpers.
extern crate std;

use soroban_sdk::{testutils::Ledger as _, xdr, Address, Env, TryIntoVal};
use std::rc::Rc;

/// Sets the ledger to testnet-like values. The test defaults (sequence 0, timestamp 0,
/// max_entry_ttl 6,312,000) differ from testnet and would hide TTL and allowance-expiry bugs.
pub fn testnet_like_ledger(env: &Env) {
    env.ledger().with_mut(|li| {
        li.sequence_number = 6_000_000;
        li.timestamp = 1_796_000_000;
        li.min_persistent_entry_ttl = 120_960;
        li.max_entry_ttl = 3_110_400;
    });
}

/// Advances time and ledger sequence together, 5 s per ledger as on testnet. Allowance expiry
/// follows the sequence and the retry schedule follows the timestamp, so they must move together.
pub fn advance(env: &Env, secs: u64) {
    env.ledger().with_mut(|li| {
        li.timestamp += secs;
        li.sequence_number += (secs / 5) as u32;
    });
}

/// Writes a classic G-account entry (100 XLM) into the test ledger and returns its address.
/// It has no trustline: open one with `StellarAssetClient::trust` where a test needs it, since
/// the missing-trustline cases need an account without one.
pub fn g_account(env: &Env, seed: u8) -> Address {
    let account_id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
        [seed; 32],
    )));
    let key = Rc::new(xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
        account_id: account_id.clone(),
    }));
    let entry = Rc::new(xdr::LedgerEntry {
        data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: account_id.clone(),
            balance: 1_000_000_000,
            flags: 0,
            home_domain: Default::default(),
            inflation_dest: None,
            num_sub_entries: 0,
            seq_num: xdr::SequenceNumber(0),
            thresholds: xdr::Thresholds([1; 4]),
            signers: Default::default(),
            ext: xdr::AccountEntryExt::V0,
        }),
        last_modified_ledger_seq: 0,
        ext: xdr::LedgerEntryExt::V0,
    });
    env.host().add_ledger_entry(&key, &entry, None).unwrap();
    xdr::ScAddress::Account(account_id)
        .try_into_val(env)
        .unwrap()
}
