use std::{
    sync::Mutex,
    time::{Duration, SystemTime},
};

pub(crate) const LIFETIME: Duration = Duration::from_secs(5 * 60);
const ATTEMPTS: u32 = 5;
// No 0/O or 1/I so codes read back unambiguously; 32 symbols divide 256, so bytes map unbiased.
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LENGTH: usize = 6;

struct PairingCode {
    code: String,
    expires_at: SystemTime,
    attempts_left: u32,
}

impl PairingCode {
    fn generate(now: SystemTime) -> Self {
        let mut bytes = [0u8; LENGTH];
        getrandom::fill(&mut bytes).expect("could not generate a pairing code");
        let code = bytes
            .iter()
            .map(|byte| char::from(ALPHABET[usize::from(*byte) % ALPHABET.len()]))
            .collect();
        Self { code, expires_at: now + LIFETIME, attempts_left: ATTEMPTS }
    }
}

fn redeem(pending: &mut Option<PairingCode>, attempt: &str, now: SystemTime) -> bool {
    let Some(code) = pending.as_mut() else {
        return false;
    };
    if now >= code.expires_at {
        *pending = None;
        return false;
    }
    let attempt: String = attempt
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|character| character.to_ascii_uppercase())
        .collect();
    if attempt == code.code {
        *pending = None;
        return true;
    }
    code.attempts_left -= 1;
    if code.attempts_left == 0 {
        *pending = None;
    }
    false
}

pub(crate) struct Pairing {
    pending: Mutex<Option<PairingCode>>,
    on_change: Box<dyn Fn(Option<&str>) + Send + Sync>,
}

impl Pairing {
    pub(crate) fn new(on_change: impl Fn(Option<&str>) + Send + Sync + 'static) -> Self {
        Self { pending: Mutex::default(), on_change: Box::new(on_change) }
    }

    // Listeners run under the lock so concurrent changes reach them in the order they happened.
    pub(crate) fn create(&self, now: SystemTime) -> Result<String, String> {
        let mut pending = self.pending.lock().map_err(|error| error.to_string())?;
        let code = PairingCode::generate(now);
        (self.on_change)(Some(&code.code));
        let created = code.code.clone();
        *pending = Some(code);
        Ok(created)
    }

    pub(crate) fn redeem(&self, attempt: &str, now: SystemTime) -> bool {
        let Ok(mut pending) = self.pending.lock() else {
            return false;
        };
        let had_code = pending.is_some();
        let paired = redeem(&mut pending, attempt, now);
        if had_code && pending.is_none() {
            (self.on_change)(None);
        }
        paired
    }

    pub(crate) fn discard(&self) {
        let Ok(mut pending) = self.pending.lock() else {
            return;
        };
        if pending.take().is_some() {
            (self.on_change)(None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn pending(code: &str, now: SystemTime) -> Option<PairingCode> {
        Some(PairingCode { code: code.to_string(), expires_at: now + LIFETIME, attempts_left: ATTEMPTS })
    }

    fn recorded_pairing() -> (Pairing, Arc<Mutex<Vec<Option<String>>>>) {
        let changes = Arc::new(Mutex::new(Vec::new()));
        let recorded = changes.clone();
        let pairing = Pairing::new(move |code| recorded.lock().unwrap().push(code.map(str::to_string)));
        (pairing, changes)
    }

    #[test]
    fn generated_codes_use_the_unambiguous_alphabet() {
        let code = PairingCode::generate(SystemTime::UNIX_EPOCH);

        assert_eq!(code.code.len(), LENGTH);
        assert!(code.code.bytes().all(|byte| ALPHABET.contains(&byte)));
    }

    #[test]
    fn a_code_signs_in_once_ignoring_case_and_separators() {
        let now = SystemTime::UNIX_EPOCH;
        let mut code = pending("ABC234", now);

        assert!(redeem(&mut code, " abc-234 ", now));
        assert!(code.is_none());
        assert!(!redeem(&mut code, "ABC234", now));
    }

    #[test]
    fn an_expired_code_is_refused_and_discarded() {
        let now = SystemTime::UNIX_EPOCH;
        let mut code = pending("ABC234", now);

        assert!(!redeem(&mut code, "ABC234", now + LIFETIME));
        assert!(code.is_none());
    }

    #[test]
    fn wrong_attempts_use_up_the_code() {
        let now = SystemTime::UNIX_EPOCH;
        let mut code = pending("ABC234", now);

        for _ in 0..ATTEMPTS - 1 {
            assert!(!redeem(&mut code, "000000", now));
        }
        assert!(code.is_some());
        assert!(!redeem(&mut code, "000000", now));
        assert!(!redeem(&mut code, "ABC234", now));
    }

    #[test]
    fn listeners_hear_each_new_code() {
        let (pairing, changes) = recorded_pairing();
        let now = SystemTime::UNIX_EPOCH;

        let first = pairing.create(now).unwrap();
        let second = pairing.create(now).unwrap();

        assert_eq!(*changes.lock().unwrap(), vec![Some(first), Some(second)]);
    }

    #[test]
    fn listeners_hear_when_the_code_is_used() {
        let (pairing, changes) = recorded_pairing();
        let now = SystemTime::UNIX_EPOCH;
        let code = pairing.create(now).unwrap();
        changes.lock().unwrap().clear();

        assert!(!pairing.redeem("000000", now));
        assert!(changes.lock().unwrap().is_empty());
        assert!(pairing.redeem(&code, now));
        assert!(!pairing.redeem(&code, now));

        assert_eq!(*changes.lock().unwrap(), vec![None]);
    }

    #[test]
    fn listeners_hear_when_the_code_expires_or_runs_out_of_attempts() {
        let (pairing, changes) = recorded_pairing();
        let now = SystemTime::UNIX_EPOCH;
        pairing.create(now).unwrap();
        assert!(!pairing.redeem("000000", now + LIFETIME));
        pairing.create(now).unwrap();
        for _ in 0..ATTEMPTS {
            assert!(!pairing.redeem("000000", now));
        }

        let changes = changes.lock().unwrap();
        assert_eq!(changes.len(), 4);
        assert_eq!(changes[1], None);
        assert_eq!(changes[3], None);
    }

    #[test]
    fn discarding_tells_listeners_only_when_a_code_was_pending() {
        let (pairing, changes) = recorded_pairing();
        pairing.discard();
        pairing.create(SystemTime::UNIX_EPOCH).unwrap();
        changes.lock().unwrap().clear();

        pairing.discard();
        pairing.discard();

        assert_eq!(*changes.lock().unwrap(), vec![None]);
    }
}
