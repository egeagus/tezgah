#![no_std]
//! Tezgah subscription: a Soroban dunning contract for USDC subscriptions.
//!
//! The plan (merchant, token, amount, interval, retry delays, grace) is fixed by the constructor
//! and never changes: there is no admin, no setter and no upgrade entry point. A fix ships as a
//! new deployment and subscribers approve again.
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, xdr::r#const as spec,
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
    Active,
    PastDue,
    Canceled,
}

/// What `status(id)` REPORTS; Expired is derived from the stored record and the ledger time.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Active,
    PastDue,
    Canceled,
    Expired,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reason {
    InsufficientBalance,
    AllowanceUnavailable,
    TransferFailed,
    BySubscriber,
}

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

/// A contract type, but not `#[contracttype]`: on soroban-sdk 30 the derive's `testutils`-only
/// XDR conversion needs `ScVal: TryFrom<&Option<Reason>>`, which stellar-xdr 30 does not provide
/// for a contract enum, so tests would not compile. The impls below are what the derive emits
/// apart from that test-only part: the same spec entry, and the same map in storage and in
/// return values. They use the SDK's hidden spec traits, so they are tied to the pinned
/// soroban-sdk =30.0.0, and the field docs below are repeated in the spec entry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Subscription {
    pub subscriber: Address,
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
    doc: spec::StringM::try_from_slice_or_panic(b""),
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
        spec_field(b"", b"state", <State as SpecTypeDef>::SPEC_TYPE_DEF),
        spec_field(b"", b"subscriber", <Address as SpecTypeDef>::SPEC_TYPE_DEF),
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
