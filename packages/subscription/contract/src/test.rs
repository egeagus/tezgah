extern crate std;

use super::*;
use crate::testutils::{advance, g_account, testnet_like_ledger};
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, MockAuth, MockAuthInvoke},
    vec, IntoVal, Symbol, Val,
};
use std::panic::{catch_unwind, AssertUnwindSafe};

const AMOUNT: i128 = 10_000_000; // 1 USDC (7 decimals)
const INTERVAL: u64 = 300; // 5 minutes
const GRACE: u64 = 300;

fn default_delays(env: &Env) -> Vec<u64> {
    vec![env, 300, 600, 1200]
}

struct Fx {
    env: Env,
    sac: Address,
    merchant: Address,
    subscriber: Address,
    contract: Address,
}

impl Fx {
    fn client(&self) -> SubscriptionContractClient<'_> {
        SubscriptionContractClient::new(&self.env, &self.contract)
    }
}

/// The default evidence plan on a testnet-like ledger, with a real SAC as the token. Merchant and
/// subscriber are generated addresses so `mock_auths` can stand in for their signatures; tests
/// that need classic accounts use `g_account`. `mock_all_auths` is for setup only.
fn setup() -> Fx {
    let env = Env::default();
    testnet_like_ledger(&env);
    env.mock_all_auths();
    let sac = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let merchant = Address::generate(&env);
    let subscriber = Address::generate(&env);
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
