extern crate std;

use super::*;
use crate::testutils::{
    advance, g_account, testnet_like_ledger, PanickingToken, PanickingTokenClient,
};
use soroban_sdk::{
    testutils::{
        Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _, IssuerFlags, MockAuth,
        MockAuthInvoke, StellarAssetContract,
    },
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{self, ScErrorCode},
    Event, IntoVal, Symbol, Val,
};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::rc::Rc;

const AMOUNT: i128 = 10_000_000; // 1 USDC (7 decimals)
const INTERVAL: u64 = 300; // 5 minutes
const GRACE: u64 = 300;

fn default_delays(env: &Env) -> Vec<u64> {
    vec![env, 300, 600, 1200]
}

struct Fx {
    env: Env,
    sac: Address,
    sac_contract: StellarAssetContract,
    merchant: Address,
    subscriber: Address,
    contract: Address,
}

impl Fx {
    fn client(&self) -> SubscriptionContractClient<'_> {
        SubscriptionContractClient::new(&self.env, &self.contract)
    }

    fn token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.sac)
    }

    fn sac_admin(&self) -> StellarAssetClient<'_> {
        StellarAssetClient::new(&self.env, &self.sac)
    }

    /// Mints `funded` plan amounts to the subscriber, approves the contract for `approved` plan
    /// amounts (live for 100,000 ledgers, about 5.8 days) and subscribes.
    fn subscribed(&self, funded: i128, approved: i128) -> u64 {
        if funded > 0 {
            self.sac_admin().mint(&self.subscriber, &(funded * AMOUNT));
        }
        let live_until = self.env.ledger().sequence() + 100_000;
        self.token().approve(
            &self.subscriber,
            &self.contract,
            &(approved * AMOUNT),
            &live_until,
        );
        self.client().subscribe(&self.subscriber)
    }

    /// The events this contract emitted in the last call, without the token's.
    fn our_events(&self) -> soroban_sdk::testutils::ContractEvents {
        self.env.events().all().filter_by_contract(&self.contract)
    }

    fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }
}

/// The default evidence plan on a testnet-like ledger, with a real SAC as the token. Merchant and
/// subscriber are generated addresses so `mock_auths` can stand in for their signatures; tests
/// that need classic accounts use `setup_classic`. `mock_all_auths` is for setup only.
fn setup() -> Fx {
    let env = Env::default();
    let merchant = Address::generate(&env);
    let subscriber = Address::generate(&env);
    setup_with(env, merchant, subscriber, |_, _| {})
}

/// Merchant and subscriber are classic G-accounts, as on testnet. The subscriber always has a
/// USDC trustline; the merchant only when `merchant_trustline`.
fn setup_classic(merchant_trustline: bool) -> Fx {
    let env = Env::default();
    let merchant = g_account(&env, 7);
    let subscriber = g_account(&env, 8);
    let (m, s) = (merchant.clone(), subscriber.clone());
    setup_with(env, merchant, subscriber, move |env, sac| {
        let admin = StellarAssetClient::new(env, sac);
        admin.trust(&s);
        if merchant_trustline {
            admin.trust(&m);
        }
    })
}

fn setup_with(
    env: Env,
    merchant: Address,
    subscriber: Address,
    before_deploy: impl FnOnce(&Env, &Address),
) -> Fx {
    testnet_like_ledger(&env);
    env.mock_all_auths();
    let sac_contract = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let sac = sac_contract.address();
    before_deploy(&env, &sac);
    let contract = env.register(
        SubscriptionContract,
        (
            merchant.clone(),
            sac.clone(),
            AMOUNT,
            INTERVAL,
            default_delays(&env),
            GRACE,
        ),
    );
    Fx {
        env,
        sac,
        sac_contract,
        merchant,
        subscriber,
        contract,
    }
}

fn panic_message(payload: std::boxed::Box<dyn std::any::Any + Send>) -> std::string::String {
    if let Some(s) = payload.downcast_ref::<std::string::String>() {
        s.clone()
    } else if let Some(s) = payload.downcast_ref::<&str>() {
        std::string::String::from(*s)
    } else {
        std::string::String::new()
    }
}

#[test]
fn constructor_fixes_the_plan() {
    let f = setup();
    let c = f.client();
    let expected = Plan {
        merchant: f.merchant.clone(),
        token: f.sac.clone(),
        amount: AMOUNT,
        interval: INTERVAL,
        retry_delays: default_delays(&f.env),
        grace: GRACE,
    };
    assert_eq!(c.plan(), expected);

    // The constructor cannot be invoked again, not even with the subscriber's or anyone's auth.
    let other = Address::generate(&f.env);
    let again = f.env.try_invoke_contract::<Val, soroban_sdk::Error>(
        &f.contract,
        &Symbol::new(&f.env, "__constructor"),
        (
            other.clone(),
            other.clone(),
            1i128,
            1u64,
            Vec::<u64>::new(&f.env),
            0u64,
        )
            .into_val(&f.env),
    );
    assert!(again.is_err(), "__constructor was callable: {again:?}");

    // No setter, admin or upgrade entry point is exported. Control: the same call path reaches an
    // exported function by name. The full exported list is checked on the WASM interface.
    let by_name = f.env.try_invoke_contract::<Plan, soroban_sdk::Error>(
        &f.contract,
        &Symbol::new(&f.env, "plan"),
        Vec::new(&f.env),
    );
    assert_eq!(by_name, Ok(Ok(expected.clone())));
    for name in [
        "upgrade",
        "set_plan",
        "update_plan",
        "set_admin",
        "admin",
        "set_merchant",
        "set_token",
        "set_amount",
        "set_interval",
        "set_retry_delays",
        "set_grace",
        "withdraw",
        "transfer",
    ] {
        for args in [Vec::new(&f.env), vec![&f.env, other.to_val()]] {
            let r = f.env.try_invoke_contract::<Val, soroban_sdk::Error>(
                &f.contract,
                &Symbol::new(&f.env, name),
                args,
            );
            assert!(r.is_err(), "{name} is exported: {r:?}");
        }
    }
    assert_eq!(c.plan(), expected);
}

#[test]
fn constructor_rejects_invalid_plan() {
    let cases: [(i128, u64, &[u64]); 4] = [
        (0, INTERVAL, &[300, 600, 1200]),    // amount 0
        (-1, INTERVAL, &[300, 600, 1200]),   // amount < 0
        (AMOUNT, 0, &[300, 600, 1200]),      // interval 0
        (AMOUNT, INTERVAL, &[300, 0, 1200]), // a zero delay
    ];
    for (amount, interval, delays) in cases {
        let env = Env::default();
        testnet_like_ledger(&env);
        let args = (
            Address::generate(&env),
            Address::generate(&env),
            amount,
            interval,
            Vec::from_slice(&env, delays),
            GRACE,
        );
        let r = catch_unwind(AssertUnwindSafe(|| {
            env.register(SubscriptionContract, args)
        }));
        let msg = panic_message(r.expect_err("an invalid plan was accepted"));
        assert!(
            msg.contains("Error(Contract, #4)"),
            "({amount}, {interval}, {delays:?}) did not fail with InvalidPlan: {msg}"
        );
    }

    // Control: no grace and no retries is a valid plan (the first failure is final).
    let env = Env::default();
    testnet_like_ledger(&env);
    let merchant = Address::generate(&env);
    let token = Address::generate(&env);
    let contract = env.register(
        SubscriptionContract,
        (
            merchant.clone(),
            token.clone(),
            1i128,
            1u64,
            Vec::<u64>::new(&env),
            0u64,
        ),
    );
    assert_eq!(
        SubscriptionContractClient::new(&env, &contract).plan(),
        Plan {
            merchant,
            token,
            amount: 1,
            interval: 1,
            retry_delays: Vec::new(&env),
            grace: 0,
        }
    );
}

#[test]
fn subscribe_requires_subscriber_signature() {
    let f = setup();
    let c = f.client();
    f.env.set_auths(&[]);
    assert!(c.try_subscribe(&f.subscriber).is_err());

    let id = c
        .mock_auths(&[MockAuth {
            address: &f.subscriber,
            invoke: &MockAuthInvoke {
                contract: &f.contract,
                fn_name: "subscribe",
                args: (f.subscriber.clone(),).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .subscribe(&f.subscriber);
    assert_eq!(
        f.env.auths(),
        std::vec![(
            f.subscriber.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.contract.clone(),
                    Symbol::new(&f.env, "subscribe"),
                    (f.subscriber.clone(),).into_val(&f.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(id, 1);
}

#[test]
fn subscribe_assigns_ids_and_allows_the_first_charge_now() {
    let f = setup();
    let c = f.client();
    let other = g_account(&f.env, 9);
    let id1 = c.subscribe(&f.subscriber);
    let id2 = c.subscribe(&other);
    assert_eq!((id1, id2), (1, 2));

    let now = f.env.ledger().timestamp();
    assert_eq!(
        c.get(&id1),
        Subscription {
            subscriber: f.subscriber.clone(),
            state: State::Active,
            failures: 0,
            reason: None,
            paid_until: None,
            next_charge_at: Some(now),
        }
    );
    let s2 = c.get(&id2);
    assert_eq!(s2.subscriber, other);
    assert_eq!(s2.next_charge_at, Some(now));
    assert_eq!(c.status(&id1), Status::Active);
}

#[test]
fn is_entitled_false_before_first_charge() {
    let f = setup();
    let c = f.client();
    let id = c.subscribe(&f.subscriber);
    assert!(!c.is_entitled(&id));
    advance(&f.env, INTERVAL + GRACE + 1);
    assert!(!c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::Active);
}

#[test]
fn unknown_id_is_not_found() {
    let f = setup();
    let c = f.client();
    c.subscribe(&f.subscriber);
    assert_eq!(c.try_get(&999), Err(Ok(SubscriptionError::NotFound)));
    assert_eq!(c.try_charge(&999), Err(Ok(SubscriptionError::NotFound)));
    assert_eq!(c.try_sweep(&999), Err(Ok(SubscriptionError::NotFound)));
    assert_eq!(c.try_cancel(&999), Err(Ok(SubscriptionError::NotFound)));
    assert_eq!(c.try_status(&999), Err(Ok(SubscriptionError::NotFound)));
    assert_eq!(
        c.try_is_entitled(&999),
        Err(Ok(SubscriptionError::NotFound))
    );
}

/// `Subscription` is not `#[contracttype]` (see lib.rs), so check that it converts to the map that
/// derive would produce: sorted symbol keys, void for None, the enums as one-symbol vectors.
#[test]
fn subscription_converts_to_the_contracttype_map() {
    use soroban_sdk::xdr::{ScMap, ScMapEntry, ScSymbol, ScVal};
    let env = Env::default();
    let s = Subscription {
        subscriber: Address::generate(&env),
        state: State::PastDue,
        failures: 2,
        reason: Some(Reason::TransferFailed),
        paid_until: Some(5),
        next_charge_at: None,
    };
    let sym = |n: &str| ScVal::Symbol(ScSymbol(n.try_into().unwrap()));
    let one = |n: &str| ScVal::Vec(Some(std::vec![sym(n)].try_into().unwrap()));
    let entry = |k: &str, val: ScVal| ScMapEntry { key: sym(k), val };
    let expected = ScVal::Map(Some(ScMap(
        std::vec![
            entry("failures", ScVal::U32(2)),
            entry("next_charge_at", ScVal::Void),
            entry("paid_until", ScVal::U64(5)),
            entry("reason", one("TransferFailed")),
            entry("state", one("PastDue")),
            entry("subscriber", ScVal::from(&s.subscriber)),
        ]
        .try_into()
        .unwrap(),
    )));

    let val: Val = s.clone().into_val(&env);
    assert_eq!(ScVal::try_from_val(&env, &val).unwrap(), expected);
    assert_eq!(Subscription::try_from_val(&env, &val).unwrap(), s);
}

// ---- charge ----

fn charge_failed(
    id: u64,
    reason: Reason,
    failures: u32,
    next_retry_at: Option<u64>,
    token_error: Option<u32>,
) -> ChargeFailed {
    ChargeFailed {
        id,
        state: State::PastDue,
        reason: Some(reason),
        failures,
        next_retry_at,
        token_error,
    }
}

fn charged(id: u64, now: u64) -> Charged {
    Charged {
        id,
        state: State::Active,
        amount: AMOUNT,
        reason: None,
        failures: 0,
        paid_until: now + INTERVAL,
        next_retry_at: Some(now + INTERVAL),
    }
}

/// The topic-0 names of this contract's events in the last call.
fn event_names(f: &Fx) -> std::vec::Vec<std::string::String> {
    f.our_events()
        .events()
        .iter()
        .map(|e| {
            let xdr::ContractEventBody::V0(body) = &e.body;
            match &body.topics[0] {
                xdr::ScVal::Symbol(s) => s.to_utf8_string().unwrap(),
                other => panic!("topic 0 is not a symbol: {other:?}"),
            }
        })
        .collect()
}

/// The data map of a contract event, as (key, value) pairs.
fn data_map(e: &xdr::ContractEvent) -> std::vec::Vec<(std::string::String, xdr::ScVal)> {
    let xdr::ContractEventBody::V0(body) = &e.body;
    match &body.data {
        xdr::ScVal::Map(Some(m)) => m
            .iter()
            .map(|entry| match &entry.key {
                xdr::ScVal::Symbol(s) => (s.to_utf8_string().unwrap(), entry.val.clone()),
                other => panic!("map key is not a symbol: {other:?}"),
            })
            .collect(),
        other => panic!("event data is not a map: {other:?}"),
    }
}

fn data_value(e: &xdr::ContractEvent, key: &str) -> xdr::ScVal {
    data_map(e)
        .into_iter()
        .find(|(k, _)| k == key)
        .unwrap_or_else(|| panic!("key {key} is missing from the event data"))
        .1
}

fn trustline_key(f: &Fx, who: &Address) -> Rc<xdr::LedgerKey> {
    let account_id = match xdr::ScAddress::from(who) {
        xdr::ScAddress::Account(a) => a,
        _ => panic!("not a G address"),
    };
    let asset = match f.sac_contract.asset() {
        xdr::Asset::CreditAlphanum4(a) => xdr::TrustLineAsset::CreditAlphanum4(a),
        other => panic!("unexpected asset {other:?}"),
    };
    Rc::new(xdr::LedgerKey::Trustline(xdr::LedgerKeyTrustLine {
        account_id,
        asset,
    }))
}

fn edit_trustline(f: &Fx, who: &Address, edit: impl FnOnce(&mut xdr::TrustLineEntry)) {
    let key = trustline_key(f, who);
    let (entry, ttl) = f.env.host().get_ledger_entry(&key).unwrap().unwrap();
    let mut entry = (*entry).clone();
    match entry.data {
        xdr::LedgerEntryData::Trustline(ref mut tl) => edit(tl),
        _ => panic!("not a trustline"),
    }
    f.env
        .host()
        .add_ledger_entry(&key, &Rc::new(entry), ttl)
        .unwrap();
}

/// A charge whose token transfer fails: the call succeeds, PastDue/TransferFailed is stored with
/// the token's error code, and the token's state is rolled back.
fn assert_transfer_failed_and_rolled_back(f: &Fx, id: u64, code: u32) {
    let c = f.client();
    let t = f.token();
    let balance = t.balance(&f.subscriber);
    let allowance = t.allowance(&f.subscriber, &f.contract);
    let now = f.now();
    assert_eq!(c.try_charge(&id), Ok(Ok(())));
    assert_eq!(
        f.env.events().all(),
        std::vec![
            charge_failed(id, Reason::TransferFailed, 1, Some(now + 300), Some(code))
                .to_xdr(&f.env, &f.contract)
        ]
    );
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures),
        (State::PastDue, Some(Reason::TransferFailed), 1)
    );
    assert_eq!(t.balance(&f.subscriber), balance);
    assert_eq!(t.allowance(&f.subscriber, &f.contract), allowance);
    assert_eq!(t.balance(&f.contract), 0);
}

/// Subscribes with nothing funded and records failures until the retries are exhausted, each at
/// its earliest allowed time. Returns the id; the subscription is then Expired.
fn exhaust_retries(f: &Fx) -> u64 {
    let c = f.client();
    let id = f.subscribed(0, 3);
    for delay in [0, 300, 600, 1200] {
        advance(&f.env, delay);
        c.charge(&id);
    }
    assert_eq!(c.get(&id).next_charge_at, None);
    id
}

#[test]
fn merchant_cannot_transfer_from_directly() {
    let f = setup();
    f.subscribed(3, 3);
    let t = f.token();

    // (a) The merchant as spender, with the merchant's own auth: the subscriber approved the
    // contract, not the merchant, so the token refuses with the SAC's AllowanceError (#9).
    let as_spender = t.try_transfer_from(&f.merchant, &f.subscriber, &f.merchant, &AMOUNT);
    std::println!("merchant as spender -> {as_spender:?}");
    assert_eq!(
        as_spender,
        Err(Ok(soroban_sdk::Error::from_contract_error(9)))
    );

    // (b) The merchant names the contract as spender from outside: only the contract itself can
    // authorize for its address.
    f.env.set_auths(&[]);
    let contract_as_spender = t.try_transfer_from(&f.contract, &f.subscriber, &f.merchant, &AMOUNT);
    std::println!("contract as spender, called from outside -> {contract_as_spender:?}");
    assert_eq!(
        contract_as_spender,
        Err(Ok(soroban_sdk::Error::from_type_and_code(
            xdr::ScErrorType::Context,
            ScErrorCode::InvalidAction
        )))
    );

    assert_eq!(t.balance(&f.merchant), 0);
    assert_eq!(t.balance(&f.subscriber), 3 * AMOUNT);
    assert_eq!(t.allowance(&f.subscriber, &f.contract), 3 * AMOUNT);
}

#[test]
fn try_transfer_from_err_is_caught_and_stored() {
    let f = setup();
    let id = f.subscribed(3, 3);
    f.sac_contract.issuer().set_flag(IssuerFlags::RevocableFlag);
    f.sac_admin().set_authorized(&f.merchant, &false);
    let t = f.token();
    let balance = t.balance(&f.subscriber);
    let allowance = t.allowance(&f.subscriber, &f.contract);
    let now = f.now();

    let r = f.client().try_charge(&id);
    std::println!("charge to a deauthorized merchant -> {r:?}");
    assert_eq!(r, Ok(Ok(())));
    // Exactly one event survives, ours: the token's own events were rolled back with it.
    let events = f.env.events().all();
    std::println!("events -> {events:?}");
    assert_eq!(
        events,
        std::vec![
            charge_failed(id, Reason::TransferFailed, 1, Some(now + 300), Some(11))
                .to_xdr(&f.env, &f.contract)
        ]
    );
    let s = f.client().get(&id);
    std::println!("stored -> {s:?}");
    assert_eq!(
        (s.state, s.reason, s.failures, s.next_charge_at),
        (
            State::PastDue,
            Some(Reason::TransferFailed),
            1,
            Some(now + 300)
        )
    );
    // The token rolled back: the allowance it spent before failing is intact.
    assert_eq!(t.allowance(&f.subscriber, &f.contract), allowance);
    assert_eq!(t.balance(&f.subscriber), balance);
    assert_eq!(t.balance(&f.contract), 0);
}

#[test]
fn charge_needs_no_signature_and_moves_exactly_the_plan_amount() {
    let f = setup();
    let id = f.subscribed(3, 3);
    let t = f.token();
    assert_eq!(t.balance(&f.contract), 0);
    f.env.set_auths(&[]); // enforcing, nobody signs
    f.client().charge(&id);
    assert_eq!(f.env.auths(), std::vec![]);
    assert_eq!(t.balance(&f.subscriber), 2 * AMOUNT);
    assert_eq!(t.balance(&f.merchant), AMOUNT);
    assert_eq!(t.balance(&f.contract), 0);
    assert_eq!(t.allowance(&f.subscriber, &f.contract), 2 * AMOUNT);
}

#[test]
fn charge_can_only_pay_the_fixed_merchant() {
    let f = setup();
    let id = f.subscribed(3, 3);
    let t = f.token();
    let stranger = Address::generate(&f.env);

    // charge takes no amount or destination: a call that adds them is rejected by the host.
    let with_dest = f.env.try_invoke_contract::<Val, soroban_sdk::Error>(
        &f.contract,
        &Symbol::new(&f.env, "charge"),
        vec![
            &f.env,
            id.into_val(&f.env),
            stranger.to_val(),
            (3 * AMOUNT).into_val(&f.env),
        ],
    );
    assert!(
        with_dest.is_err(),
        "charge accepted extra arguments: {with_dest:?}"
    );
    assert_eq!(t.balance(&f.subscriber), 3 * AMOUNT);

    f.env.set_auths(&[]); // the stranger triggers it without signing anything
    f.client().charge(&id);
    assert_eq!(t.balance(&f.merchant), AMOUNT);
    assert_eq!(t.balance(&stranger), 0);
    assert_eq!(t.balance(&f.contract), 0);
    assert_eq!(t.balance(&f.subscriber), 2 * AMOUNT);
}

#[test]
fn success_starts_the_period_at_landing_time() {
    let f = setup();
    let id = f.subscribed(3, 3);
    let s0 = f.now();
    advance(&f.env, 1000);
    f.client().charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![charged(id, s0 + 1000).to_xdr(&f.env, &f.contract)]
    );
    let s = f.client().get(&id);
    assert_eq!(s.paid_until, Some(s0 + 1000 + INTERVAL));
    assert_eq!(s.next_charge_at, Some(s0 + 1000 + INTERVAL));
    assert_eq!((s.state, s.failures, s.reason), (State::Active, 0, None));
}

#[test]
fn second_charge_in_the_same_interval_is_too_early() {
    let f = setup();
    let id = f.subscribed(3, 3);
    let c = f.client();
    c.charge(&id);
    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    advance(&f.env, INTERVAL - 1);
    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    advance(&f.env, 1);
    assert_eq!(c.try_charge(&id), Ok(Ok(())));
    assert_eq!(f.token().balance(&f.merchant), 2 * AMOUNT);
}

#[test]
fn balance_short_records_insufficient_balance_without_transfer() {
    let f = setup();
    f.sac_admin().mint(&f.subscriber, &(AMOUNT - 1));
    let id = f.subscribed(0, 3);
    let now = f.now();
    assert_eq!(f.client().try_charge(&id), Ok(Ok(())));
    assert_eq!(
        f.env.events().all(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 1, Some(now + 300), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    let s = f.client().get(&id);
    assert_eq!(
        (
            s.state,
            s.reason,
            s.failures,
            s.next_charge_at,
            s.paid_until
        ),
        (
            State::PastDue,
            Some(Reason::InsufficientBalance),
            1,
            Some(now + 300),
            None
        )
    );
    let t = f.token();
    assert_eq!(t.balance(&f.subscriber), AMOUNT - 1);
    assert_eq!(t.balance(&f.merchant), 0);
    assert_eq!(t.allowance(&f.subscriber, &f.contract), 3 * AMOUNT);
}

#[test]
fn subscriber_without_trustline_records_insufficient_balance() {
    let f = setup_classic(true);
    let t = f.token();
    let no_trustline = g_account(&f.env, 9);
    // The SAC's balance() itself fails for an account without a trustline.
    assert_eq!(
        t.try_balance(&no_trustline),
        Err(Ok(soroban_sdk::Error::from_contract_error(13)))
    );
    // Approve works without a trustline: the allowance is contract data.
    let live_until = f.env.ledger().sequence() + 1000;
    t.approve(&no_trustline, &f.contract, &(3 * AMOUNT), &live_until);
    let id = f.client().subscribe(&no_trustline);
    assert_eq!(f.client().try_charge(&id), Ok(Ok(())));
    let s = f.client().get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures),
        (State::PastDue, Some(Reason::InsufficientBalance), 1)
    );
}

#[test]
fn balance_is_checked_before_allowance() {
    let f = setup();
    f.sac_admin().mint(&f.subscriber, &(AMOUNT - 1));
    let live_until = f.env.ledger().sequence() + 1000;
    f.token()
        .approve(&f.subscriber, &f.contract, &(AMOUNT - 1), &live_until);
    let id = f.client().subscribe(&f.subscriber);
    f.client().charge(&id);
    assert_eq!(
        f.client().get(&id).reason,
        Some(Reason::InsufficientBalance)
    );
}

#[test]
fn allowance_short_records_allowance_unavailable() {
    let f = setup();
    f.sac_admin().mint(&f.subscriber, &(3 * AMOUNT));
    let live_until = f.env.ledger().sequence() + 1000;
    f.token()
        .approve(&f.subscriber, &f.contract, &(AMOUNT - 1), &live_until);
    let id = f.client().subscribe(&f.subscriber);
    let now = f.now();
    f.client().charge(&id);
    assert_eq!(
        f.env.events().all(),
        std::vec![
            charge_failed(id, Reason::AllowanceUnavailable, 1, Some(now + 300), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    let t = f.token();
    assert_eq!(t.balance(&f.subscriber), 3 * AMOUNT);
    assert_eq!(t.balance(&f.merchant), 0);
    assert_eq!(t.allowance(&f.subscriber, &f.contract), AMOUNT - 1);
}

#[test]
fn allowance_expired_records_allowance_unavailable() {
    let f = setup();
    f.sac_admin().mint(&f.subscriber, &(3 * AMOUNT));
    let live_until = f.env.ledger().sequence() + 10;
    f.token()
        .approve(&f.subscriber, &f.contract, &(3 * AMOUNT), &live_until);
    let id = f.client().subscribe(&f.subscriber);
    f.client().charge(&id); // still live
    advance(&f.env, INTERVAL); // 60 ledgers: past live_until
    assert!(f.env.ledger().sequence() > live_until);
    assert_eq!(f.token().allowance(&f.subscriber, &f.contract), 0);
    f.client().charge(&id);
    let s = f.client().get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures),
        (State::PastDue, Some(Reason::AllowanceUnavailable), 1)
    );
    assert_eq!(f.token().balance(&f.merchant), AMOUNT);
}

#[test]
fn allowance_revoked_records_allowance_unavailable() {
    let f = setup();
    let id = f.subscribed(3, 3);
    f.client().charge(&id);
    // Revoking on the token instead of calling cancel.
    let seq = f.env.ledger().sequence();
    f.token().approve(&f.subscriber, &f.contract, &0, &seq);
    advance(&f.env, INTERVAL);
    f.client().charge(&id);
    let s = f.client().get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures),
        (State::PastDue, Some(Reason::AllowanceUnavailable), 1)
    );
    assert_eq!(f.token().balance(&f.merchant), AMOUNT);
}

#[test]
fn transfer_failed_when_merchant_trustline_missing() {
    let f = setup_classic(false);
    let id = f.subscribed(3, 3);
    assert_transfer_failed_and_rolled_back(&f, id, 13); // TrustlineMissingError
}

#[test]
fn transfer_failed_when_merchant_trustline_limit_is_reached() {
    let f = setup_classic(true);
    let id = f.subscribed(3, 3);
    edit_trustline(&f, &f.merchant, |tl| tl.limit = tl.balance); // limit == balance (0)
    assert_transfer_failed_and_rolled_back(&f, id, 10); // BalanceError
    assert_eq!(f.token().balance(&f.merchant), 0);
}

#[test]
fn transfer_failed_when_subscriber_usdc_is_locked_in_a_sell_offer() {
    let f = setup_classic(true);
    let id = f.subscribed(3, 3);
    // A resting sell offer for all of it: balance() still reports the full trustline balance,
    // but the selling liabilities make none of it spendable.
    edit_trustline(&f, &f.subscriber, |tl| {
        tl.ext = xdr::TrustLineEntryExt::V1(xdr::TrustLineEntryV1 {
            liabilities: xdr::Liabilities {
                buying: 0,
                selling: tl.balance,
            },
            ext: xdr::TrustLineEntryV1Ext::V0,
        });
    });
    assert_eq!(f.token().balance(&f.subscriber), 3 * AMOUNT);
    assert_transfer_failed_and_rolled_back(&f, id, 10); // BalanceError
    assert_eq!(f.token().balance(&f.merchant), 0);
}

#[test]
fn failure_count_increments_and_success_clears_it() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(0, 3);
    let t1 = f.now();
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 1, Some(t1 + 300), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    advance(&f.env, 300);
    let t2 = f.now();
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 2, Some(t2 + 600), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    assert_eq!(c.get(&id).failures, 2);
    f.sac_admin().mint(&f.subscriber, &AMOUNT);
    advance(&f.env, 600);
    let t3 = f.now();
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![charged(id, t3).to_xdr(&f.env, &f.contract)]
    );
    let s = c.get(&id);
    assert_eq!((s.state, s.failures, s.reason), (State::Active, 0, None));
}

#[test]
fn retry_schedule_defaults_are_1_2_4_intervals_then_exhausted() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(1, 3);
    c.charge(&id); // t0: the only funded period
    let t0 = f.now();
    let mut expected_next = std::vec::Vec::new();
    // Each attempt lands at its earliest allowed time: t0+I, then 1, 2 and 4 intervals apart.
    for (k, wait) in [
        (1u32, INTERVAL),
        (2, INTERVAL),
        (3, 2 * INTERVAL),
        (4, 4 * INTERVAL),
    ] {
        advance(&f.env, wait);
        let tk = f.now();
        c.charge(&id);
        let next = match k {
            1 => Some(tk + INTERVAL),
            2 => Some(tk + 2 * INTERVAL),
            3 => Some(tk + 4 * INTERVAL),
            _ => None,
        };
        assert_eq!(
            f.our_events(),
            std::vec![
                charge_failed(id, Reason::InsufficientBalance, k, next, None)
                    .to_xdr(&f.env, &f.contract)
            ]
        );
        assert_eq!(c.get(&id).next_charge_at, next);
        expected_next.push(next);
    }
    // First failure at t0+I; retries 1, 3 and 7 intervals after it.
    let t1 = t0 + INTERVAL;
    assert_eq!(
        expected_next,
        std::vec![
            Some(t1 + INTERVAL),
            Some(t1 + 3 * INTERVAL),
            Some(t1 + 7 * INTERVAL),
            None
        ]
    );
    assert_eq!(c.status(&id), Status::Expired);
    assert_eq!(c.get(&id).state, State::PastDue);
}

#[test]
fn too_early_is_refused_between_retries_and_allowed_exactly_at_next_retry_at() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(0, 3);
    c.charge(&id);
    let next = c.get(&id).next_charge_at.unwrap();
    advance(&f.env, next - f.now() - 1);
    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    assert_eq!(c.get(&id).failures, 1);
    advance(&f.env, 1);
    assert_eq!(f.now(), next);
    assert_eq!(c.try_charge(&id), Ok(Ok(())));
    assert_eq!(c.get(&id).failures, 2);
}

#[test]
fn stranger_cannot_burn_retries_in_one_ledger() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(0, 3);
    f.env.set_auths(&[]); // a stranger, signing nothing
    c.charge(&id);
    for _ in 0..3 {
        assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    }
    let s = c.get(&id);
    assert_eq!((s.failures, s.next_charge_at), (1, Some(f.now() + 300)));
}

#[test]
fn refused_call_changes_nothing_and_emits_no_event() {
    let f = setup();
    let c = f.client();

    // TooEarly
    let id = f.subscribed(3, 3);
    c.charge(&id);
    let before = c.get(&id);
    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    assert_eq!(f.env.events().all(), std::vec![]);
    assert_eq!(c.get(&id), before);

    // AlreadyCanceled
    let f = setup();
    let c = f.client();
    let id = exhaust_retries(&f);
    advance(&f.env, 1);
    c.charge(&id); // writes Canceled
    assert_eq!(c.get(&id).state, State::Canceled);
    let before = c.get(&id);
    assert_eq!(
        c.try_charge(&id),
        Err(Ok(SubscriptionError::AlreadyCanceled))
    );
    assert_eq!(f.env.events().all(), std::vec![]);
    assert_eq!(c.get(&id), before);
}

#[test]
fn events_carry_state_reason_failures_and_next_time() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(1, 3);
    let one = |name: &str| {
        xdr::ScVal::Vec(Some(
            std::vec![xdr::ScVal::Symbol(xdr::ScSymbol(name.try_into().unwrap()))]
                .try_into()
                .unwrap(),
        ))
    };
    let keys = |e: &xdr::ContractEvent| -> std::vec::Vec<std::string::String> {
        data_map(e).into_iter().map(|(k, _)| k).collect()
    };

    // charged: void reason, next_retry_at = now + interval.
    let t0 = f.now();
    c.charge(&id);
    let ev = f.our_events();
    assert_eq!(ev, std::vec![charged(id, t0).to_xdr(&f.env, &f.contract)]);
    let e = &ev.events()[0];
    let xdr::ContractEventBody::V0(body) = &e.body;
    assert_eq!(
        body.topics.to_vec(),
        std::vec![
            xdr::ScVal::Symbol(xdr::ScSymbol("charged".try_into().unwrap())),
            xdr::ScVal::U64(id)
        ]
    );
    assert_eq!(
        keys(e),
        [
            "amount",
            "failures",
            "next_retry_at",
            "paid_until",
            "reason",
            "state"
        ]
    );
    assert_eq!(data_value(e, "reason"), xdr::ScVal::Void);
    assert_eq!(data_value(e, "failures"), xdr::ScVal::U32(0));
    assert_eq!(
        data_value(e, "next_retry_at"),
        xdr::ScVal::U64(t0 + INTERVAL)
    );
    assert_eq!(data_value(e, "state"), one("Active"));

    // charge_failed 1 to 3: reason and next_retry_at set, token_error void (not TransferFailed).
    let mut tk = t0;
    for (k, wait, delay) in [(1u32, INTERVAL, 300), (2, 300, 600), (3, 600, 1200)] {
        advance(&f.env, wait);
        tk += wait;
        c.charge(&id);
        let ev = f.our_events();
        assert_eq!(
            ev,
            std::vec![
                charge_failed(id, Reason::InsufficientBalance, k, Some(tk + delay), None)
                    .to_xdr(&f.env, &f.contract)
            ]
        );
        let e = &ev.events()[0];
        assert_eq!(
            keys(e),
            [
                "failures",
                "next_retry_at",
                "reason",
                "state",
                "token_error"
            ]
        );
        assert_eq!(data_value(e, "reason"), one("InsufficientBalance"));
        assert_eq!(data_value(e, "failures"), xdr::ScVal::U32(k));
        assert_eq!(data_value(e, "next_retry_at"), xdr::ScVal::U64(tk + delay));
        assert_eq!(data_value(e, "token_error"), xdr::ScVal::Void);
        assert_eq!(data_value(e, "state"), one("PastDue"));
    }

    // charge_failed 4: next_retry_at is a void key.
    advance(&f.env, 1200);
    c.charge(&id);
    let ev = f.our_events();
    assert_eq!(
        ev,
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 4, None, None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    let e = &ev.events()[0];
    assert_eq!(
        keys(e),
        [
            "failures",
            "next_retry_at",
            "reason",
            "state",
            "token_error"
        ]
    );
    assert_eq!(data_value(e, "next_retry_at"), xdr::ScVal::Void);

    // canceled (dunning): reason set to the last failure's, next_retry_at a void key.
    c.charge(&id);
    let ev = f.our_events();
    let expected = Canceled {
        id,
        state: State::Canceled,
        reason: Some(Reason::InsufficientBalance),
        failures: 4,
        next_retry_at: None,
    };
    assert_eq!(ev, std::vec![expected.to_xdr(&f.env, &f.contract)]);
    let e = &ev.events()[0];
    assert_eq!(keys(e), ["failures", "next_retry_at", "reason", "state"]);
    assert_eq!(data_value(e, "reason"), one("InsufficientBalance"));
    assert_eq!(data_value(e, "failures"), xdr::ScVal::U32(4));
    assert_eq!(data_value(e, "next_retry_at"), xdr::ScVal::Void);
    assert_eq!(data_value(e, "state"), one("Canceled"));

    // charge_failed with TransferFailed: token_error set.
    let f = setup();
    let id = f.subscribed(3, 3);
    f.sac_contract.issuer().set_flag(IssuerFlags::RevocableFlag);
    f.sac_admin().set_authorized(&f.merchant, &false);
    let now = f.now();
    f.client().charge(&id);
    let ev = f.our_events();
    assert_eq!(
        ev,
        std::vec![
            charge_failed(id, Reason::TransferFailed, 1, Some(now + 300), Some(11))
                .to_xdr(&f.env, &f.contract)
        ]
    );
    let e = &ev.events()[0];
    assert_eq!(data_value(e, "token_error"), xdr::ScVal::U32(11));
    assert_eq!(data_value(e, "reason"), one("TransferFailed"));
}

#[test]
fn every_write_emits_exactly_one_named_event() {
    let f = setup();
    let c = f.client();
    let t = f.token();
    let none: std::vec::Vec<std::string::String> = std::vec![];

    let id = f.subscribed(2, 12);
    assert_eq!(event_names(&f), none, "subscribe emits no event");

    c.charge(&id);
    assert_eq!(event_names(&f), ["charged"]);

    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    assert_eq!(
        f.env.events().all(),
        std::vec![],
        "a refused call emits nothing"
    );

    // A caught token failure leaves only our event: the token's events were rolled back.
    f.sac_contract.issuer().set_flag(IssuerFlags::RevocableFlag);
    f.sac_admin().set_authorized(&f.merchant, &false);
    advance(&f.env, INTERVAL);
    c.charge(&id);
    assert_eq!(event_names(&f), ["charge_failed"]);
    assert_eq!(f.env.events().all().events().len(), 1);

    f.sac_admin().set_authorized(&f.merchant, &true);
    advance(&f.env, 300);
    c.charge(&id);
    assert_eq!(event_names(&f), ["charged"]);

    // Spend the rest elsewhere, then fail until the retries are exhausted.
    let other = Address::generate(&f.env);
    t.transfer(&f.subscriber, &other, &t.balance(&f.subscriber));
    for wait in [INTERVAL, 300, 600, 1200] {
        advance(&f.env, wait);
        c.charge(&id);
        assert_eq!(event_names(&f), ["charge_failed"]);
    }
    c.charge(&id);
    assert_eq!(event_names(&f), ["canceled"]);

    assert_eq!(
        c.try_charge(&id),
        Err(Ok(SubscriptionError::AlreadyCanceled))
    );
    assert_eq!(
        f.env.events().all(),
        std::vec![],
        "a refused call emits nothing"
    );
}

#[test]
fn contract_usdc_balance_is_always_zero() {
    let f = setup();
    let c = f.client();
    let t = f.token();
    let check = |step: &str| assert_eq!(t.balance(&f.contract), 0, "after {step}");

    let id = f.subscribed(3, 12);
    check("subscribe");
    let unfunded = Address::generate(&f.env);
    let live_until = f.env.ledger().sequence() + 100_000;
    t.approve(&unfunded, &f.contract, &(12 * AMOUNT), &live_until);
    let id2 = c.subscribe(&unfunded);
    check("second subscribe");

    c.charge(&id);
    check("charge");
    c.charge(&id2);
    check("failed charge");
    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    check("refused charge");

    advance(&f.env, INTERVAL);
    f.sac_contract.issuer().set_flag(IssuerFlags::RevocableFlag);
    f.sac_admin().set_authorized(&f.merchant, &false);
    c.charge(&id);
    assert_eq!(c.get(&id).reason, Some(Reason::TransferFailed));
    check("caught transfer failure");
    f.sac_admin().set_authorized(&f.merchant, &true);

    for wait in [300, INTERVAL] {
        advance(&f.env, wait);
        c.charge(&id);
        check("charge");
        let _ = c.try_charge(&id2);
        check("charge of the unfunded subscription");
    }
    assert_eq!(t.balance(&f.subscriber), 0);

    // Out of funds: fail until the retries are exhausted, then the dunning cancel.
    for wait in [INTERVAL, 300, 600, 1200] {
        advance(&f.env, wait);
        c.charge(&id);
        check("failed charge");
    }
    c.charge(&id);
    check("dunning cancel");
    assert_eq!(c.get(&id).state, State::Canceled);
    assert_eq!(
        c.try_charge(&id),
        Err(Ok(SubscriptionError::AlreadyCanceled))
    );
    check("refused charge");
    assert_eq!(t.balance(&f.merchant), 3 * AMOUNT);
}

#[test]
fn non_contract_host_error_is_stored_as_transfer_failed_without_token_error() {
    let env = Env::default();
    testnet_like_ledger(&env);
    env.mock_all_auths();
    let token = env.register(PanickingToken, ());
    let merchant = Address::generate(&env);
    let subscriber = Address::generate(&env);
    let contract = env.register(
        SubscriptionContract,
        (
            merchant.clone(),
            token.clone(),
            AMOUNT,
            INTERVAL,
            default_delays(&env),
            GRACE,
        ),
    );
    let c = SubscriptionContractClient::new(&env, &contract);

    // Control: the token's failure is a host error that is not of the Contract type.
    let direct = PanickingTokenClient::new(&env, &token).try_transfer_from(
        &contract,
        &subscriber,
        &merchant,
        &AMOUNT,
    );
    std::println!("panicking transfer_from -> {direct:?}");
    match direct {
        Err(Ok(e)) => assert!(!e.is_type(xdr::ScErrorType::Contract), "{e:?}"),
        other => panic!("expected a host error, got {other:?}"),
    }

    let id = c.subscribe(&subscriber);
    let now = env.ledger().timestamp();
    assert_eq!(c.try_charge(&id), Ok(Ok(())));
    let ev = env.events().all().filter_by_contract(&contract);
    assert_eq!(
        ev,
        std::vec![
            charge_failed(id, Reason::TransferFailed, 1, Some(now + 300), None)
                .to_xdr(&env, &contract)
        ]
    );
    // The key is there, with a void value.
    assert_eq!(data_value(&ev.events()[0], "token_error"), xdr::ScVal::Void);
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures),
        (State::PastDue, Some(Reason::TransferFailed), 1)
    );
}

// ---- entitlement, derived state, sweep and cancel ----

/// `setup()` with a non-default plan: the same token, merchant and subscriber, another instance.
fn setup_plan(interval: u64, delays: &[u64], grace: u64) -> Fx {
    let f = setup();
    let contract = f.env.register(
        SubscriptionContract,
        (
            f.merchant.clone(),
            f.sac.clone(),
            AMOUNT,
            interval,
            Vec::from_slice(&f.env, delays),
            grace,
        ),
    );
    Fx { contract, ..f }
}

fn canceled(id: u64, reason: Reason, failures: u32) -> Canceled {
    Canceled {
        id,
        state: State::Canceled,
        reason: Some(reason),
        failures,
        next_retry_at: None,
    }
}

const DAY: u64 = 86_400;

#[test]
fn late_retry_starts_new_period_no_backcharge() {
    let f = setup();
    let c = f.client();
    let t = f.token();
    let id = f.subscribed(1, 12);
    let t0 = f.now();
    c.charge(&id); // the only funded period, t0 .. t0+I
    advance(&f.env, INTERVAL);
    c.charge(&id); // failure 1 at t0+I, retry at t0+2I
    advance(&f.env, INTERVAL);
    c.charge(&id); // failure 2 at t0+2I, retry at t0+4I
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.failures, s.next_charge_at),
        (State::PastDue, 2, Some(t0 + 4 * INTERVAL))
    );
    assert!(!c.is_entitled(&id)); // grace ended at t0+2I

    f.sac_admin().mint(&f.subscriber, &(5 * AMOUNT)); // the balance is refilled
    advance(&f.env, 2 * INTERVAL);
    assert_eq!(f.now(), t0 + 4 * INTERVAL);
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![charged(id, t0 + 4 * INTERVAL).to_xdr(&f.env, &f.contract)]
    );

    // t0+I .. t0+4I had no service and is never charged: the merchant got exactly 2A, and the new
    // period starts when the retry lands, not at the old paid_until.
    let s = c.get(&id);
    std::println!("after the late retry -> {s:?}");
    assert_eq!(t.balance(&f.merchant), 2 * AMOUNT);
    assert_eq!(t.balance(&f.subscriber), 4 * AMOUNT);
    assert_eq!(
        s,
        Subscription {
            subscriber: f.subscriber.clone(),
            state: State::Active,
            failures: 0,
            reason: None,
            paid_until: Some(t0 + 5 * INTERVAL),
            next_charge_at: Some(t0 + 5 * INTERVAL),
        }
    );
    assert!(c.is_entitled(&id));
    // And the next charge waits for that new period to end.
    assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
    assert_eq!(t.balance(&f.merchant), 2 * AMOUNT);
}

/// The SOW's "is_entitled grace-window test".
#[test]
fn is_entitled_true_in_grace_false_from_grace_end() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(1, 12);
    let t0 = f.now();
    c.charge(&id);
    assert!(c.is_entitled(&id));
    let paid_until = c.get(&id).paid_until.unwrap();
    assert_eq!(paid_until, t0 + INTERVAL);

    advance(&f.env, INTERVAL);
    c.charge(&id); // fails: PastDue, inside grace
    assert_eq!(c.status(&id), Status::PastDue);
    assert!(c.is_entitled(&id));

    advance(&f.env, paid_until + GRACE - 1 - f.now());
    std::println!(
        "paid_until + grace - 1 = {} -> is_entitled {}",
        f.now(),
        c.is_entitled(&id)
    );
    assert!(c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::PastDue);

    advance(&f.env, 1);
    std::println!(
        "paid_until + grace     = {} -> is_entitled {}",
        f.now(),
        c.is_entitled(&id)
    );
    assert_eq!(f.now(), paid_until + GRACE);
    assert!(!c.is_entitled(&id));
    advance(&f.env, 1);
    assert!(!c.is_entitled(&id));
    assert_eq!(c.get(&id).state, State::PastDue);

    // A successful retry restores it.
    f.sac_admin().mint(&f.subscriber, &AMOUNT);
    c.charge(&id);
    assert_eq!(c.status(&id), Status::Active);
    assert!(c.is_entitled(&id));

    // Cancel ends it at once, inside the paid period.
    c.cancel(&id);
    assert!(f.now() < c.get(&id).paid_until.unwrap());
    assert!(!c.is_entitled(&id));
}

#[test]
fn monthly_plan_with_1_3_7_day_retries_and_3_day_grace() {
    let f = setup_plan(30 * DAY, &[DAY, 2 * DAY, 4 * DAY], 3 * DAY);
    let c = f.client();
    assert_eq!(
        c.plan().retry_delays,
        vec![&f.env, 86_400u64, 172_800, 345_600]
    );
    let id = f.subscribed(1, 12);
    let t0 = f.now();
    c.charge(&id);
    let paid_until = t0 + 30 * DAY;
    assert_eq!(c.get(&id).paid_until, Some(paid_until));

    // Real failed charges, each at the stored next retry time.
    advance(&f.env, 30 * DAY);
    let t1 = f.now();
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 1, Some(t1 + DAY), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    assert_eq!(c.get(&id).next_charge_at, Some(t1 + DAY));
    assert!(c.is_entitled(&id));
    assert_eq!(f.token().balance(&f.subscriber), 0); // the token is live: a genuine shortfall

    advance(&f.env, c.get(&id).next_charge_at.unwrap() - f.now());
    let t2 = f.now();
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 2, Some(t2 + 2 * DAY), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    assert_eq!(c.get(&id).next_charge_at, Some(t2 + 2 * DAY));

    // Grace is 3 days from the end of the paid period, independent of the retries.
    advance(&f.env, paid_until + 3 * DAY - 1 - f.now());
    assert!(c.is_entitled(&id));
    advance(&f.env, 1);
    assert_eq!(f.now(), paid_until + 3 * DAY);
    assert!(!c.is_entitled(&id));

    let t3 = f.now();
    assert_eq!(c.get(&id).next_charge_at, Some(t3));
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 3, Some(t3 + 4 * DAY), None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    assert_eq!(c.get(&id).next_charge_at, Some(t3 + 4 * DAY));

    advance(&f.env, c.get(&id).next_charge_at.unwrap() - f.now());
    let t4 = f.now();
    c.charge(&id);
    assert_eq!(
        f.our_events(),
        std::vec![
            charge_failed(id, Reason::InsufficientBalance, 4, None, None)
                .to_xdr(&f.env, &f.contract)
        ]
    );
    assert_eq!(c.get(&id).next_charge_at, None);

    // The retries landed 1, 3 and 7 days after the first failure.
    assert_eq!((t2 - t1, t3 - t1, t4 - t1), (DAY, 3 * DAY, 7 * DAY));
    assert_eq!(c.status(&id), Status::Expired);
    assert_eq!(c.get(&id).state, State::PastDue);
}

#[test]
fn failed_first_charge_gives_no_grace() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(0, 3);
    c.charge(&id);
    let s = c.get(&id);
    assert_eq!((s.state, s.paid_until), (State::PastDue, None));
    assert!(!c.is_entitled(&id));
    advance(&f.env, 1);
    assert!(!c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::PastDue);
}

#[test]
fn active_past_paid_period_without_charge_loses_entitlement_after_grace() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(3, 3);
    c.charge(&id);
    let paid_until = c.get(&id).paid_until.unwrap();

    // Nobody calls charge.
    advance(&f.env, paid_until + GRACE - 1 - f.now());
    assert!(c.is_entitled(&id));
    advance(&f.env, 1);
    assert!(!c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::Active);
    assert_eq!(c.get(&id).state, State::Active);
}

#[test]
fn expired_is_derived_not_stored() {
    let f = setup();
    let c = f.client();
    let id = exhaust_retries(&f);
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.failures, s.next_charge_at),
        (State::PastDue, 4, None)
    );
    assert_eq!(c.status(&id), Status::Expired);
    assert!(!c.is_entitled(&id));
    advance(&f.env, 10 * INTERVAL);
    assert_eq!(c.status(&id), Status::Expired);
    assert_eq!(c.get(&id), s);
}

#[test]
fn retries_exhausted_inside_grace_is_not_expired_yet() {
    // One retry, 300 s after the first failure; grace 3000 s outlasts it.
    let f = setup_plan(INTERVAL, &[300], 3000);
    let c = f.client();
    let id = f.subscribed(1, 3);
    let t0 = f.now();
    c.charge(&id);
    advance(&f.env, INTERVAL);
    c.charge(&id); // failure 1
    advance(&f.env, 300);
    c.charge(&id); // failure 2: the retries are exhausted
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.failures, s.next_charge_at),
        (State::PastDue, 2, None)
    );
    let grace_end = t0 + INTERVAL + 3000;

    for at in [f.now(), grace_end - 1] {
        advance(&f.env, at - f.now());
        assert_eq!(c.status(&id), Status::PastDue);
        assert!(c.is_entitled(&id));
        assert_eq!(c.try_sweep(&id), Err(Ok(SubscriptionError::TooEarly)));
        assert_eq!(c.try_charge(&id), Err(Ok(SubscriptionError::TooEarly)));
        assert_eq!(c.get(&id), s);
    }

    advance(&f.env, 1);
    assert_eq!(c.status(&id), Status::Expired);
    assert!(!c.is_entitled(&id));
    assert_eq!(c.try_sweep(&id), Ok(Ok(())));
    assert_eq!(
        f.our_events(),
        std::vec![canceled(id, Reason::InsufficientBalance, 2).to_xdr(&f.env, &f.contract)]
    );
    assert_eq!(c.get(&id).state, State::Canceled);
}

#[test]
fn stored_state_stays_past_due_between_grace_end_and_last_retry() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(1, 3);
    let t0 = f.now();
    c.charge(&id);
    let grace_end = t0 + INTERVAL + GRACE;
    let check = |when: &str| {
        assert!(f.now() >= grace_end, "{when}");
        assert_eq!(c.get(&id).state, State::PastDue, "{when}");
        assert_eq!(c.status(&id), Status::PastDue, "{when}");
        assert!(!c.is_entitled(&id), "{when}");
    };

    advance(&f.env, INTERVAL);
    c.charge(&id); // failure 1, inside grace
    advance(&f.env, 300);
    assert_eq!(f.now(), grace_end);
    check("at grace end");
    c.charge(&id); // failure 2
    check("after failure 2");
    advance(&f.env, 599);
    check("before retry 2");
    advance(&f.env, 1);
    c.charge(&id); // failure 3
    check("after failure 3");
    advance(&f.env, 1199);
    check("just before the last retry");
}

#[test]
fn successful_retry_after_grace_end_returns_to_active() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(1, 3);
    let t0 = f.now();
    c.charge(&id);
    advance(&f.env, INTERVAL);
    c.charge(&id); // failure 1 at t0+I, retry due from t0+2I = grace end
    advance(&f.env, 2 * INTERVAL);
    assert_eq!(f.now(), t0 + 3 * INTERVAL);
    assert!(!c.is_entitled(&id));
    assert_eq!(c.get(&id).state, State::PastDue);

    f.sac_admin().mint(&f.subscriber, &AMOUNT);
    c.charge(&id);
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.failures, s.reason, s.paid_until),
        (State::Active, 0, None, Some(t0 + 4 * INTERVAL))
    );
    assert!(c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::Active);
    assert_eq!(f.token().balance(&f.merchant), 2 * AMOUNT);
}

#[test]
fn read_functions_write_nothing() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let f = setup();
    let c = f.client();
    let id = f.subscribed(1, 3);
    c.charge(&id);
    advance(&f.env, INTERVAL);
    c.charge(&id); // PastDue
                   // Let the TTLs fall below the extension threshold, so any extend_ttl would show.
    advance(&f.env, 31 * DAY);
    let ttls = || {
        f.env.as_contract(&f.contract, || {
            (
                f.env.storage().persistent().get_ttl(&DataKey::Sub(id)),
                f.env.storage().instance().get_ttl(),
            )
        })
    };
    let (sub_ttl, instance_ttl) = ttls();
    assert!(sub_ttl < TTL_THRESHOLD && instance_ttl < TTL_THRESHOLD);

    let before = f.env.to_ledger_snapshot().ledger_entries;
    assert!(!c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::PastDue);
    c.get(&id);
    c.plan();
    assert_eq!(f.env.to_ledger_snapshot().ledger_entries, before);
    assert_eq!(ttls(), (sub_ttl, instance_ttl));
    assert_eq!(f.env.events().all(), std::vec![]);
}

#[test]
fn charge_after_retries_exhausted_writes_canceled_with_last_reason() {
    let f = setup();
    let c = f.client();
    let t = f.token();
    let id = exhaust_retries(&f);
    // Funded again: a transfer, if it were attempted, would now succeed.
    f.sac_admin().mint(&f.subscriber, &(3 * AMOUNT));
    advance(&f.env, 1);

    assert_eq!(c.try_charge(&id), Ok(Ok(())));
    assert_eq!(
        f.env.events().all(),
        std::vec![canceled(id, Reason::InsufficientBalance, 4).to_xdr(&f.env, &f.contract)]
    );
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures, s.next_charge_at),
        (State::Canceled, Some(Reason::InsufficientBalance), 4, None)
    );
    assert_eq!(t.balance(&f.subscriber), 3 * AMOUNT);
    assert_eq!(t.balance(&f.merchant), 0);
    assert_eq!(c.status(&id), Status::Canceled);
}

#[test]
fn sweep_after_retries_exhausted_writes_canceled() {
    let f = setup();
    let c = f.client();
    let t = f.token();
    let id = exhaust_retries(&f);
    f.sac_admin().mint(&f.subscriber, &(3 * AMOUNT));
    advance(&f.env, 1);

    f.env.set_auths(&[]); // anyone, signing nothing
    assert_eq!(c.try_sweep(&id), Ok(Ok(())));
    assert_eq!(f.env.auths(), std::vec![]);
    // Only our event: the token was not called to move anything.
    assert_eq!(
        f.env.events().all(),
        std::vec![canceled(id, Reason::InsufficientBalance, 4).to_xdr(&f.env, &f.contract)]
    );
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures, s.next_charge_at),
        (State::Canceled, Some(Reason::InsufficientBalance), 4, None)
    );
    assert_eq!(t.balance(&f.subscriber), 3 * AMOUNT);
    assert_eq!(t.balance(&f.merchant), 0);
    assert_eq!(t.allowance(&f.subscriber, &f.contract), 3 * AMOUNT);
}

#[test]
fn sweep_while_a_retry_is_due_is_too_early() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(0, 3);
    c.charge(&id); // failure 1, retry at +300
    let s = c.get(&id);
    for wait in [0, 299, 1, 1000] {
        advance(&f.env, wait);
        assert_eq!(c.try_sweep(&id), Err(Ok(SubscriptionError::TooEarly)));
        assert_eq!(f.env.events().all(), std::vec![]);
        assert_eq!(c.get(&id), s);
        assert_eq!(c.status(&id), Status::PastDue);
    }
}

#[test]
fn sweep_on_active_is_too_early() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(3, 3);
    assert_eq!(c.try_sweep(&id), Err(Ok(SubscriptionError::TooEarly)));
    c.charge(&id);
    let s = c.get(&id);
    assert_eq!(c.try_sweep(&id), Err(Ok(SubscriptionError::TooEarly)));
    // Still Active long after the paid period and grace, with no charge attempted.
    advance(&f.env, 10 * INTERVAL);
    assert_eq!(c.try_sweep(&id), Err(Ok(SubscriptionError::TooEarly)));
    assert_eq!(f.env.events().all(), std::vec![]);
    assert_eq!(c.get(&id), s);
}

#[test]
fn cancel_requires_subscriber_signature() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(3, 3);
    c.charge(&id);
    let s = c.get(&id);

    f.env.set_auths(&[]);
    assert!(c.try_cancel(&id).is_err());
    let stranger = Address::generate(&f.env);
    let r = c
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &f.contract,
                fn_name: "cancel",
                args: (id,).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .try_cancel(&id);
    assert!(r.is_err(), "a stranger canceled: {r:?}");
    assert_eq!(c.get(&id), s);

    c.mock_auths(&[MockAuth {
        address: &f.subscriber,
        invoke: &MockAuthInvoke {
            contract: &f.contract,
            fn_name: "cancel",
            args: (id,).into_val(&f.env),
            sub_invokes: &[],
        },
    }])
    .cancel(&id);
    assert_eq!(
        f.env.auths(),
        std::vec![(
            f.subscriber.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.contract.clone(),
                    Symbol::new(&f.env, "cancel"),
                    (id,).into_val(&f.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(c.get(&id).state, State::Canceled);
}

#[test]
fn cancel_writes_canceled_by_subscriber_not_a_failure() {
    // From Active: failures stay 0.
    let f = setup();
    let c = f.client();
    let id = f.subscribed(3, 3);
    c.charge(&id);
    let paid_until = c.get(&id).paid_until;
    assert!(c.is_entitled(&id));
    c.cancel(&id);
    assert_eq!(
        f.env.events().all(),
        std::vec![canceled(id, Reason::BySubscriber, 0).to_xdr(&f.env, &f.contract)]
    );
    assert_eq!(
        c.get(&id),
        Subscription {
            subscriber: f.subscriber.clone(),
            state: State::Canceled,
            failures: 0,
            reason: Some(Reason::BySubscriber),
            paid_until,
            next_charge_at: None,
        }
    );
    assert!(!c.is_entitled(&id));
    assert_eq!(c.status(&id), Status::Canceled);
    assert_eq!(f.token().balance(&f.merchant), AMOUNT);

    // From PastDue with 2 failures: the count stays 2, the failure reason is replaced.
    let f = setup();
    let c = f.client();
    let id = f.subscribed(0, 3);
    c.charge(&id);
    advance(&f.env, 300);
    c.charge(&id);
    assert_eq!(c.get(&id).failures, 2);
    c.cancel(&id);
    assert_eq!(
        f.env.events().all(),
        std::vec![canceled(id, Reason::BySubscriber, 2).to_xdr(&f.env, &f.contract)]
    );
    let s = c.get(&id);
    assert_eq!(
        (s.state, s.reason, s.failures, s.next_charge_at),
        (State::Canceled, Some(Reason::BySubscriber), 2, None)
    );
    assert!(!c.is_entitled(&id));
}

#[test]
fn charge_after_canceled_is_refused() {
    let f = setup();
    let c = f.client();
    let id = f.subscribed(3, 3);
    c.charge(&id);
    c.cancel(&id);
    let s = c.get(&id);
    // Also once a charge would otherwise be due again.
    for wait in [0, INTERVAL] {
        advance(&f.env, wait);
        let r = c.try_charge(&id);
        assert_eq!(r, Err(Ok(SubscriptionError::AlreadyCanceled)));
        assert_eq!(SubscriptionError::AlreadyCanceled as u32, 3);
        assert_eq!(f.env.events().all(), std::vec![]);
        assert_eq!(c.get(&id), s);
    }
    assert_eq!(f.token().balance(&f.merchant), AMOUNT);
}

#[test]
fn sweep_and_cancel_after_canceled_are_refused() {
    // canceled_is_terminal: by the subscriber, and by dunning.
    let f = setup();
    let c = f.client();
    let by_dunning = exhaust_retries(&f);
    c.sweep(&by_dunning);
    let by_subscriber = f.subscribed(3, 3);
    c.cancel(&by_subscriber);

    for id in [by_subscriber, by_dunning] {
        let s = c.get(&id);
        assert_eq!(s.state, State::Canceled);
        advance(&f.env, INTERVAL);
        assert_eq!(
            c.try_sweep(&id),
            Err(Ok(SubscriptionError::AlreadyCanceled))
        );
        assert_eq!(f.env.events().all(), std::vec![]);
        assert_eq!(
            c.try_cancel(&id),
            Err(Ok(SubscriptionError::AlreadyCanceled))
        );
        assert_eq!(f.env.events().all(), std::vec![]);
        assert_eq!(
            c.try_charge(&id),
            Err(Ok(SubscriptionError::AlreadyCanceled))
        );
        assert_eq!(c.get(&id), s);
        assert_eq!(c.status(&id), Status::Canceled);
    }
}

#[test]
fn writes_extend_ttl() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let f = setup();
    let c = f.client();
    let ttls = |id: u64| {
        f.env.as_contract(&f.contract, || {
            (
                f.env.storage().persistent().get_ttl(&DataKey::Sub(id)),
                f.env.storage().instance().get_ttl(),
            )
        })
    };
    // 31 days: below the 30-day threshold, so the next write must extend to 60 days.
    let decay = |id: u64| {
        advance(&f.env, 31 * DAY);
        let (sub, instance) = ttls(id);
        assert!(sub < TTL_THRESHOLD && instance < TTL_THRESHOLD);
    };
    let extended = |id: u64, after: &str| {
        let (sub, instance) = ttls(id);
        assert!(sub >= TTL_EXTEND_TO - 1, "{after}: entry TTL {sub}");
        assert!(
            instance >= TTL_EXTEND_TO - 1,
            "{after}: instance TTL {instance}"
        );
    };

    let id = f.subscribed(3, 3);
    extended(id, "subscribe");

    decay(id);
    let live_until = f.env.ledger().sequence() + 100_000;
    f.token()
        .approve(&f.subscriber, &f.contract, &(3 * AMOUNT), &live_until);
    c.charge(&id);
    assert_eq!(c.get(&id).state, State::Active);
    extended(id, "charge");

    decay(id);
    f.token()
        .approve(&f.subscriber, &f.contract, &0, &f.env.ledger().sequence());
    c.charge(&id);
    assert_eq!(c.get(&id).reason, Some(Reason::AllowanceUnavailable));
    extended(id, "failed charge");

    decay(id);
    c.cancel(&id);
    extended(id, "cancel");

    // Spend the rest elsewhere, so the new subscription fails until its retries are exhausted.
    let t = f.token();
    let other = Address::generate(&f.env);
    t.transfer(&f.subscriber, &other, &t.balance(&f.subscriber));
    let id = exhaust_retries(&f);
    decay(id);
    c.sweep(&id);
    assert_eq!(c.get(&id).state, State::Canceled);
    extended(id, "sweep");
}
