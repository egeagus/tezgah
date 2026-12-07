#![no_std]
//! Tezgah subscription: a Soroban dunning contract for USDC subscriptions.
//!
//! The plan (merchant, token, amount, interval, retry delays, grace) is fixed by the constructor
//! and never changes: there is no admin, no setter and no upgrade entry point. A fix ships as a
//! new deployment and subscribers approve again.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    xdr::{r#const as spec, ScErrorType},
    Address, ConversionError, Env, EnvBase, MapObject, SpecName, SpecTypeDef, TryFromVal,
    TryIntoVal, Val, Vec,
};

/// Error codes are frozen: EVIDENCE.md and the generated bindings map them by number.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SubscriptionError {
    /// No subscription has this id.
    NotFound = 1,
    /// `charge` or `sweep` before it is allowed.
    TooEarly = 2,
    /// `charge`, `sweep` or `cancel` on a Canceled subscription.
    AlreadyCanceled = 3,
    /// The constructor arguments were rejected.
    InvalidPlan = 4,
}

/// The STORED states, exactly three. Expired is never stored.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum State {
    /// Subscribed, or the last charge succeeded.
    Active,
    /// The last charge attempt failed.
    PastDue,
    /// Final: canceled by the subscriber or after the retries and grace ran out.
    Canceled,
}

/// What `status(id)` REPORTS; Expired is derived from the stored record and the ledger time.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    /// Stored Active.
    Active,
    /// Stored PastDue while a retry is due or grace still runs.
    PastDue,
    /// Stored Canceled.
    Canceled,
    /// Stored PastDue, retries exhausted and grace over: `sweep` or `charge` writes Canceled.
    Expired,
}

/// Why the last charge failed, or BySubscriber after `cancel`.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reason {
    /// The subscriber's token balance is below the plan amount.
    InsufficientBalance,
    /// The allowance to this contract is missing, expired, revoked or below the plan amount.
    AllowanceUnavailable,
    /// The token transfer itself failed.
    TransferFailed,
    /// The subscriber canceled.
    BySubscriber,
}

/// The plan, fixed by the constructor and never changed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Plan {
    /// Receives every charge.
    pub merchant: Address,
    /// The USDC Stellar Asset Contract.
    pub token: Address,
    /// Per period, in the token's 7-decimal units, > 0.
    pub amount: i128,
    /// Seconds per period, > 0.
    pub interval: u64,
    /// Seconds to the retry after the k-th failure (k = 1..len), each > 0.
    pub retry_delays: Vec<u64>,
    /// Seconds of service after the end of the paid period.
    pub grace: u64,
}

/// One subscription record, as stored and as `get(id)` returns it.
///
/// A contract type, but not `#[contracttype]`: on soroban-sdk 30 the derive's `testutils`-only
/// XDR conversion needs `ScVal: TryFrom<&Option<Reason>>`, which stellar-xdr 30 does not provide
/// for a contract enum, so tests would not compile. The impls below are what the derive emits
/// apart from that test-only part: the same spec entry, and the same map in storage and in
/// return values. They use the SDK's hidden spec traits, so they are tied to the pinned
/// soroban-sdk =30.0.0, and the field docs below are repeated in the spec entry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Subscription {
    /// Signs `subscribe` and `cancel`, and pays every charge.
    pub subscriber: Address,
    /// The stored state; `status(id)` derives Expired from it.
    pub state: State,
    /// Failures since the last success (0 after a success or after subscribe).
    pub failures: u32,
    /// Reason of the last failure; BySubscriber after cancel; None if never failed or after a success.
    pub reason: Option<Reason>,
    /// End of the last paid period; None = never charged.
    pub paid_until: Option<u64>,
    /// Earliest time `charge(id)` may attempt a transfer; None = no further attempt.
    pub next_charge_at: Option<u64>,
}

/// The field names sorted, as the spec and the host map order them.
const SUBSCRIPTION_KEYS: [&str; 6] = [
    "failures",
    "next_charge_at",
    "paid_until",
    "reason",
    "state",
    "subscriber",
];

impl SpecName for Subscription {
    const SPEC_NAME: &'static str = concat!("::", module_path!(), "::Subscription");
}

impl SpecTypeDef for Subscription {
    const SPEC_TYPE_DEF: spec::ScSpecTypeDef = spec::ScSpecTypeDef::Udt(spec::ScSpecTypeUdt {
        name: spec::StringM::try_from_str_or_panic(Self::SPEC_NAME),
    });
}

const fn spec_field(
    doc: &'static [u8],
    name: &'static [u8],
    type_: spec::ScSpecTypeDef,
) -> spec::ScSpecUdtStructFieldV0 {
    spec::ScSpecUdtStructFieldV0 {
        doc: spec::StringM::try_from_slice_or_panic(doc),
        name: spec::StringM::try_from_slice_or_panic(name),
        type_,
    }
}

const SUBSCRIPTION_SPEC: spec::ScSpecEntry = spec::ScSpecEntry::UdtStructV0(spec::ScSpecUdtStructV0 {
    doc: spec::StringM::try_from_slice_or_panic(
        b"One subscription record, as stored and as `get(id)` returns it.",
    ),
    lib: spec::StringM::try_from_slice_or_panic(b""),
    name: spec::StringM::try_from_str_or_panic(Subscription::SPEC_NAME),
    fields: spec::VecM::try_from_slice_or_panic(&[
        spec_field(
            b"Failures since the last success (0 after a success or after subscribe).",
            b"failures",
            <u32 as SpecTypeDef>::SPEC_TYPE_DEF,
        ),
        spec_field(
            b"Earliest time `charge(id)` may attempt a transfer; None = no further attempt.",
            b"next_charge_at",
            <Option<u64> as SpecTypeDef>::SPEC_TYPE_DEF,
        ),
        spec_field(
            b"End of the last paid period; None = never charged.",
            b"paid_until",
            <Option<u64> as SpecTypeDef>::SPEC_TYPE_DEF,
        ),
        spec_field(
            b"Reason of the last failure; BySubscriber after cancel; None if never failed or after a success.",
            b"reason",
            <Option<Reason> as SpecTypeDef>::SPEC_TYPE_DEF,
        ),
        spec_field(
            b"The stored state; `status(id)` derives Expired from it.",
            b"state",
            <State as SpecTypeDef>::SPEC_TYPE_DEF,
        ),
        spec_field(
            b"Signs `subscribe` and `cancel`, and pays every charge.",
            b"subscriber",
            <Address as SpecTypeDef>::SPEC_TYPE_DEF,
        ),
    ]),
});

// The derive's static name: the linker orders the spec entries by it.
#[allow(dead_code)]
#[cfg_attr(target_family = "wasm", link_section = "contractspecv0")]
static __SPEC_XDR_TYPE_SUBSCRIPTION: [u8; SUBSCRIPTION_SPEC.const_xdr_len()] =
    SUBSCRIPTION_SPEC.const_to_xdr();

impl TryFromVal<Env, Val> for Subscription {
    type Error = ConversionError;
    fn try_from_val(env: &Env, val: &Val) -> Result<Self, ConversionError> {
        let mut vals = [Val::VOID.to_val(); 6];
        let map: MapObject = val.try_into().map_err(|_| ConversionError)?;
        env.sparse_map_unpack_to_slice(map, &SUBSCRIPTION_KEYS, &mut vals)
            .map_err(|_| ConversionError)?;
        Ok(Self {
            failures: vals[0].try_into_val(env)?,
            next_charge_at: vals[1].try_into_val(env)?,
            paid_until: vals[2].try_into_val(env)?,
            reason: vals[3].try_into_val(env)?,
            state: vals[4].try_into_val(env)?,
            subscriber: vals[5].try_into_val(env)?,
        })
    }
}

impl TryFromVal<Env, Subscription> for Val {
    type Error = ConversionError;
    fn try_from_val(env: &Env, val: &Subscription) -> Result<Self, ConversionError> {
        let vals: [Val; 6] = [
            val.failures.try_into_val(env)?,
            val.next_charge_at.try_into_val(env)?,
            val.paid_until.try_into_val(env)?,
            val.reason.try_into_val(env)?,
            val.state.try_into_val(env)?,
            val.subscriber.try_into_val(env)?,
        ];
        Ok(env
            .map_new_from_slices(&SUBSCRIPTION_KEYS, &vals)
            .map_err(|_| ConversionError)?
            .into())
    }
}

impl TryFromVal<Env, &Subscription> for Val {
    type Error = ConversionError;
    fn try_from_val(env: &Env, val: &&Subscription) -> Result<Self, ConversionError> {
        <Val as TryFromVal<Env, Subscription>>::try_from_val(env, *val)
    }
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Plan,
    NextId,
    Sub(u64),
}

// Every recorded success, failure and cancellation emits exactly one of these events. All three
// carry `reason`, `failures` and `next_retry_at` under the same keys; `sparse = false` keeps a
// None in the data map as an explicit void value instead of dropping the key.

/// A successful charge. Void `reason` means success.
#[contractevent(sparse = false)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Charged {
    /// The subscription id.
    #[topic]
    pub id: u64,
    /// Always Active.
    pub state: State,
    /// The plan amount moved to the merchant.
    pub amount: i128,
    /// Always void.
    pub reason: Option<Reason>,
    /// Always 0.
    pub failures: u32,
    /// End of the new paid period: landing time plus one interval.
    pub paid_until: u64,
    /// Always set: the next allowed charge time, landing time plus one interval.
    pub next_retry_at: Option<u64>,
}

/// A recorded failed charge.
#[contractevent(sparse = false)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChargeFailed {
    /// The subscription id.
    #[topic]
    pub id: u64,
    /// Always PastDue.
    pub state: State,
    /// Always set.
    pub reason: Option<Reason>,
    /// Failures since the last success, including this one.
    pub failures: u32,
    /// Void after the last retry: no further attempt.
    pub next_retry_at: Option<u64>,
    /// The token's contract error code (10, 11 or 13 on the SAC); set only for TransferFailed.
    pub token_error: Option<u32>,
}

/// A cancellation, by the subscriber or after the retries are exhausted and grace is over.
#[contractevent(sparse = false)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Canceled {
    /// The subscription id.
    #[topic]
    pub id: u64,
    /// Always Canceled.
    pub state: State,
    /// Always set: BySubscriber, or the reason of the last failure.
    pub reason: Option<Reason>,
    /// Failures since the last success; unchanged by `cancel`.
    pub failures: u32,
    /// Always void: no further attempt.
    pub next_retry_at: Option<u64>,
}

// TTL policy: every write extends the subscription entry and the instance. 5 s ledgers on testnet.
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 60 * DAY_LEDGERS;

fn plan(env: &Env) -> Plan {
    env.storage().instance().get(&DataKey::Plan).unwrap()
}

fn load(env: &Env, id: u64) -> Result<Subscription, SubscriptionError> {
    env.storage()
        .persistent()
        .get(&DataKey::Sub(id))
        .ok_or(SubscriptionError::NotFound)
}

fn save(env: &Env, id: u64, s: &Subscription) {
    let key = DataKey::Sub(id);
    let persistent = env.storage().persistent();
    persistent.set(&key, s);
    persistent.extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn now(env: &Env) -> u64 {
    env.ledger().timestamp()
}

/// Never paid means no grace at all.
fn grace_over(p: &Plan, s: &Subscription, now: u64) -> bool {
    match s.paid_until {
        None => true,
        Some(t) => now >= t + p.grace,
    }
}

/// The derived Expired condition: retries exhausted and grace over.
fn cancel_due(p: &Plan, s: &Subscription, now: u64) -> bool {
    s.state == State::PastDue && s.next_charge_at.is_none() && grace_over(p, s, now)
}

fn entitled(p: &Plan, s: &Subscription, now: u64) -> bool {
    s.state != State::Canceled && matches!(s.paid_until, Some(t) if now < t + p.grace)
}

fn derived_status(p: &Plan, s: &Subscription, now: u64) -> Status {
    match s.state {
        State::Active => Status::Active,
        State::Canceled => Status::Canceled,
        State::PastDue => {
            if cancel_due(p, s, now) {
                Status::Expired
            } else {
                Status::PastDue
            }
        }
    }
}

/// Dunning cancellation: keeps the last failure's reason and the failure count.
fn write_canceled(env: &Env, id: u64, mut s: Subscription) {
    s.state = State::Canceled;
    s.next_charge_at = None;
    debug_assert!(s.reason.is_some()); // PastDue always has a reason
    save(env, id, &s);
    Canceled {
        id,
        state: s.state,
        reason: s.reason,
        failures: s.failures,
        next_retry_at: None,
    }
    .publish(env);
}

/// The dunning contract: one plan per deployment, no admin, no upgrade.
#[contract]
pub struct SubscriptionContract;

#[contractimpl]
impl SubscriptionContract {
    /// Runs exactly once, atomically with creation. An invalid plan fails the deployment.
    pub fn __constructor(
        env: Env,
        merchant: Address,
        token: Address,
        amount: i128,
        interval: u64,
        retry_delays: Vec<u64>,
        grace: u64,
    ) {
        // A zero delay would let a stranger burn several retries in one ledger.
        if amount <= 0 || interval == 0 || retry_delays.iter().any(|d| d == 0) {
            panic_with_error!(&env, SubscriptionError::InvalidPlan);
        }
        let st = env.storage().instance();
        st.set(
            &DataKey::Plan,
            &Plan {
                merchant,
                token,
                amount,
                interval,
                retry_delays,
                grace,
            },
        );
        st.set(&DataKey::NextId, &1u64);
        st.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Needs the subscriber's signature. The first charge is allowed immediately. No event: the
    /// named events are for a success, a failure and a cancellation.
    pub fn subscribe(env: Env, subscriber: Address) -> u64 {
        subscriber.require_auth();
        let instance = env.storage().instance();
        let id: u64 = instance.get(&DataKey::NextId).unwrap();
        instance.set(&DataKey::NextId, &(id + 1));
        save(
            &env,
            id,
            &Subscription {
                subscriber,
                state: State::Active,
                failures: 0,
                reason: None,
                paid_until: None,
                next_charge_at: Some(now(&env)),
            },
        );
        id
    }

    /// Anyone can call it; it needs no signature. Moves exactly the plan amount from the
    /// subscriber to the plan merchant when both the balance and the allowance cover it, and
    /// records a failure otherwise. A recorded failure is a successful call.
    pub fn charge(env: Env, id: u64) -> Result<(), SubscriptionError> {
        let p = plan(&env);
        let mut s = load(&env, id)?;
        if s.state == State::Canceled {
            return Err(SubscriptionError::AlreadyCanceled);
        }
        let now = now(&env);
        if cancel_due(&p, &s, now) {
            write_canceled(&env, id, s);
            return Ok(());
        }
        match s.next_charge_at {
            // Retries exhausted while grace still runs (only plans whose grace outlasts them).
            None => return Err(SubscriptionError::TooEarly),
            Some(t) if now < t => return Err(SubscriptionError::TooEarly),
            _ => {}
        }

        let token = token::TokenClient::new(&env, &p.token);
        let me = env.current_contract_address();
        // The SAC's balance() fails (#13) for an account without a trustline: that reads as 0.
        let balance = match token.try_balance(&s.subscriber) {
            Ok(Ok(b)) => b,
            _ => 0,
        };
        let outcome = if balance < p.amount {
            Err((Reason::InsufficientBalance, None))
        } else if token.allowance(&s.subscriber, &me) < p.amount {
            // Missing, short, expired or revoked: all read below the amount.
            Err((Reason::AllowanceUnavailable, None))
        } else {
            match token.try_transfer_from(&me, &s.subscriber, &p.merchant, &p.amount) {
                Ok(Ok(())) => Ok(()),
                // Only a token contract error carries a code; the token's state is rolled back.
                Err(Ok(e)) if e.is_type(ScErrorType::Contract) => {
                    Err((Reason::TransferFailed, Some(e.get_code())))
                }
                Err(_) | Ok(Err(_)) => Err((Reason::TransferFailed, None)),
            }
        };

        match outcome {
            Ok(()) => {
                // One period starting when it lands, never from the old paid_until.
                s.state = State::Active;
                s.failures = 0;
                s.reason = None;
                s.paid_until = Some(now + p.interval);
                s.next_charge_at = Some(now + p.interval);
                save(&env, id, &s);
                Charged {
                    id,
                    state: s.state,
                    amount: p.amount,
                    reason: None,
                    failures: 0,
                    paid_until: now + p.interval,
                    next_retry_at: s.next_charge_at,
                }
                .publish(&env);
            }
            Err((reason, token_error)) => {
                s.state = State::PastDue;
                s.failures += 1;
                s.reason = Some(reason);
                // None after the last retry.
                s.next_charge_at = p.retry_delays.get(s.failures - 1).map(|d| now + d);
                save(&env, id, &s);
                ChargeFailed {
                    id,
                    state: s.state,
                    reason: s.reason,
                    failures: s.failures,
                    next_retry_at: s.next_charge_at,
                    token_error,
                }
                .publish(&env);
            }
        }
        Ok(())
    }

    /// Anyone can call it; it needs no signature and moves no funds. Writes Canceled once the
    /// retries are exhausted and grace is over (the derived Expired state), and refuses with
    /// TooEarly otherwise: while a retry is due, while Active, or while grace still runs.
    pub fn sweep(env: Env, id: u64) -> Result<(), SubscriptionError> {
        let p = plan(&env);
        let s = load(&env, id)?;
        if s.state == State::Canceled {
            return Err(SubscriptionError::AlreadyCanceled);
        }
        if cancel_due(&p, &s, now(&env)) {
            write_canceled(&env, id, s);
            return Ok(());
        }
        Err(SubscriptionError::TooEarly)
    }

    /// Needs the subscriber's signature. Writes Canceled with the reason BySubscriber and leaves
    /// the failure count unchanged: a voluntary exit is never stored as a failed payment.
    /// Entitlement ends at once.
    pub fn cancel(env: Env, id: u64) -> Result<(), SubscriptionError> {
        let mut s = load(&env, id)?;
        s.subscriber.require_auth();
        if s.state == State::Canceled {
            return Err(SubscriptionError::AlreadyCanceled);
        }
        s.state = State::Canceled;
        s.reason = Some(Reason::BySubscriber);
        s.next_charge_at = None;
        save(&env, id, &s);
        Canceled {
            id,
            state: s.state,
            reason: s.reason,
            failures: s.failures,
            next_retry_at: None,
        }
        .publish(&env);
        Ok(())
    }

    /// Read-only. True while not Canceled and before the end of the paid period plus grace.
    pub fn is_entitled(env: Env, id: u64) -> Result<bool, SubscriptionError> {
        let s = load(&env, id)?;
        Ok(entitled(&plan(&env), &s, now(&env)))
    }

    /// Read-only. Reports Expired when retries are exhausted and grace is over.
    pub fn status(env: Env, id: u64) -> Result<Status, SubscriptionError> {
        let s = load(&env, id)?;
        Ok(derived_status(&plan(&env), &s, now(&env)))
    }

    /// Read-only. The stored record.
    pub fn get(env: Env, id: u64) -> Result<Subscription, SubscriptionError> {
        load(&env, id)
    }

    /// Read-only. The plan fixed at creation.
    pub fn plan(env: Env) -> Plan {
        plan(&env)
    }
}

#[cfg(test)]
mod test;
#[cfg(test)]
mod testutils;
