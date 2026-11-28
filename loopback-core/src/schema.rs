use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub rules_end: String,
    pub gag_end: String,
    pub pet_end: String,
    pub pet_amount: f64,
    pub pet_type: i64,
    pub bimbo_end: String,
    pub horny_end: String,
    pub bimbo_word_length: i64,
    pub drone_end: String,
    pub uwu_end: String,
    pub censored_end: String,
    pub censored_replacement: String,
    pub debug: bool,
    /// Added below a message in debug mode; `{original}` stands for the message before changes.
    #[serde(default = "default_debug_message")]
    pub debug_message: String,
    #[serde(default)]
    pub blocked_by_dom: bool,
    /// Keeps the Vencord plugin from being turned off. Anyone who can edit the config can lock it
    /// on; only an allowed editor can unlock it (the store keeps it on when the owner saves).
    /// None: sent by a plugin from before the lock, which leaves it as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_locked: Option<bool>,
    /// A message from the owner that is just the safeword goes out unchanged and pauses every change
    /// for `safeword_duration` (like "1h" or "30m"); empty: no safeword. The pause runs from
    /// `safeword_started` to `safeword_end` unless the owner stopped it (`safeword_stopped` at or
    /// after its start). Only the owner can change these; see the store.
    #[serde(default)]
    pub safeword: String,
    #[serde(default = "default_safeword_duration")]
    pub safeword_duration: String,
    #[serde(default = "default_epoch")]
    pub safeword_started: String,
    #[serde(default = "default_epoch")]
    pub safeword_end: String,
    #[serde(default = "default_epoch")]
    pub safeword_stopped: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    /// Stable id that rule actions use to target this rule. 0 on configs saved before ids
    /// existed; the plugins assign ids when they load such a config.
    #[serde(default)]
    pub id: i64,
    pub rule_regex: String,
    pub rule_replacement: String,
    pub regex_normalize: bool,
    pub enabled: bool,
    pub chance_to_apply: f64,
    pub order: i64,
    pub group_id: i64,
    #[serde(default)]
    pub actions: Vec<RuleAction>,
}

/// A config change a rule makes each time it matches. The plugins own the meaning of
/// `target`/`op`/`value` and ignore actions they don't understand, so this only checks the shape.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleAction {
    pub target: String,
    pub op: String,
    #[serde(default)]
    pub value: serde_json::Value,
    /// Whether the change waits until the message is done; unset means the plugins' default for the target.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_message: Option<bool>,
    /// Ceiling of an increase or floor of a decrease, in the value's units; unset means no limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleGroup {
    pub id: i64,
    #[serde(default = "default_group_name")]
    pub name: String,
    #[serde(default = "default_group_timeout_end")]
    pub timeout_end: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub order: i64,
    #[serde(default)]
    pub disabled_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WhitelistItem {
    pub server_name: String,
    pub discord_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScopeFilterMode {
    Whitelist,
    Blacklist,
}

impl Default for ScopeFilterMode {
    fn default() -> Self {
        Self::Whitelist
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DroneConfig {
    pub drone_health: i64,
    pub speech_header: String,
    pub speech_footer: String,
    pub action_header: String,
    pub action_footer: String,
    pub whisper_header: String,
    pub whisper_footer: String,
    pub loud_header: String,
    pub loud_footer: String,
    pub drone_term: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalConfig {
    pub config: Config,
    pub rules: Vec<Rule>,
    pub rules_groups: Vec<RuleGroup>,
    #[serde(default)]
    pub whitelist: Vec<WhitelistItem>,
    #[serde(default)]
    pub blacklist: Vec<WhitelistItem>,
    #[serde(default)]
    pub filter_mode: ScopeFilterMode,
    pub pet_words: Vec<String>,
    pub censored_words: Vec<String>,
    pub drone_config: DroneConfig,
}

impl Default for LocalConfig {
    fn default() -> Self {
        Self {
            config: Config {
                rules_end: "9999-12-31T23:59:59.000Z".to_string(),
                gag_end: "1970-01-01T00:00:00.000Z".to_string(),
                pet_end: "1970-01-01T00:00:00.000Z".to_string(),
                pet_amount: 0.0,
                pet_type: 0,
                bimbo_end: "1970-01-01T00:00:00.000Z".to_string(),
                horny_end: "1970-01-01T00:00:00.000Z".to_string(),
                bimbo_word_length: 12,
                drone_end: "1970-01-01T00:00:00.000Z".to_string(),
                uwu_end: "1970-01-01T00:00:00.000Z".to_string(),
                censored_end: "1970-01-01T00:00:00.000Z".to_string(),
                censored_replacement: "*".to_string(),
                debug: false,
                debug_message: default_debug_message(),
                blocked_by_dom: false,
                plugin_locked: None,
                safeword: String::new(),
                safeword_duration: default_safeword_duration(),
                safeword_started: default_epoch(),
                safeword_end: default_epoch(),
                safeword_stopped: default_epoch(),
            },
            rules: vec![],
            rules_groups: vec![],
            whitelist: vec![],
            blacklist: vec![],
            filter_mode: ScopeFilterMode::Whitelist,
            pet_words: vec![],
            censored_words: vec![],
            drone_config: DroneConfig {
                drone_health: 100,
                speech_header: "Acknowledged".to_string(),
                speech_footer: "Compliance complete".to_string(),
                action_header: "ACTION".to_string(),
                action_footer: "ACTION COMPLETE".to_string(),
                whisper_header: "WHISPER".to_string(),
                whisper_footer: "WHISPER COMPLETE".to_string(),
                loud_header: "LOUD".to_string(),
                loud_footer: "LOUD COMPLETE".to_string(),
                drone_term: "Drone".to_string(),
            },
        }
    }
}

impl LocalConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !(0.0..=1.0).contains(&self.config.pet_amount) {
            return Err("config.pet_amount must be between 0 and 1".to_string());
        }
        if self.config.bimbo_word_length < 1 {
            return Err("config.bimbo_word_length must be at least 1".to_string());
        }
        if self.config.censored_replacement.is_empty() {
            return Err("config.censored_replacement must not be empty".to_string());
        }
        if !(0..=100).contains(&self.drone_config.drone_health) {
            return Err("drone_config.drone_health must be between 0 and 100".to_string());
        }

        for rule in &self.rules {
            if !(0.0..=1.0).contains(&rule.chance_to_apply) {
                return Err("rules[*].chance_to_apply must be between 0 and 1".to_string());
            }
        }

        for group in &self.rules_groups {
            if group.id < 1 {
                return Err("rules_groups[*].id must be at least 1".to_string());
            }
            if group.order < 0 {
                return Err("rules_groups[*].order must be 0 or greater".to_string());
            }
        }

        for item in &self.whitelist {
            if !item.discord_id.is_empty() && !is_discord_id(&item.discord_id) {
                return Err("whitelist[*].discord_id must be numeric".to_string());
            }
        }
        for item in &self.blacklist {
            if !item.discord_id.is_empty() && !is_discord_id(&item.discord_id) {
                return Err("blacklist[*].discord_id must be numeric".to_string());
            }
        }

        Ok(())
    }
}

pub fn is_discord_id(value: &str) -> bool {
    !value.is_empty() && value.chars().all(|c| c.is_ascii_digit())
}

fn default_group_timeout_end() -> String {
    "9999-12-31T23:59:59.000Z".to_string()
}

fn default_group_name() -> String {
    "Unnamed Group".to_string()
}

fn default_debug_message() -> String {
    "(original message: {original})".to_string()
}

fn default_safeword_duration() -> String {
    "1h".to_string()
}

fn default_epoch() -> String {
    "1970-01-01T00:00:00.000Z".to_string()
}

fn default_true() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::{LocalConfig, Rule, RuleGroup, ScopeFilterMode};

    #[test]
    fn missing_scope_lists_default_to_empty() {
        let json = r#"{
            "config": {
                "rules_end": "9999-12-31T23:59:59.000Z",
                "gag_end": "1970-01-01T00:00:00.000Z",
                "pet_end": "1970-01-01T00:00:00.000Z",
                "pet_amount": 0.0,
                "pet_type": 0,
                "bimbo_end": "1970-01-01T00:00:00.000Z",
                "horny_end": "1970-01-01T00:00:00.000Z",
                "bimbo_word_length": 12,
                "drone_end": "1970-01-01T00:00:00.000Z",
                "uwu_end": "1970-01-01T00:00:00.000Z",
                "censored_end": "1970-01-01T00:00:00.000Z",
                "censored_replacement": "*",
                "debug": false
            },
            "rules": [],
            "rules_groups": [],
            "pet_words": [],
            "censored_words": [],
            "drone_config": {
                "drone_health": 100,
                "speech_header": "Acknowledged",
                "speech_footer": "Compliance complete",
                "action_header": "ACTION",
                "action_footer": "ACTION COMPLETE",
                "whisper_header": "WHISPER",
                "whisper_footer": "WHISPER COMPLETE",
                "loud_header": "LOUD",
                "loud_footer": "LOUD COMPLETE",
                "drone_term": "Drone"
            }
        }"#;

        let parsed: LocalConfig = serde_json::from_str(json).expect("legacy config should parse");
        assert!(parsed.whitelist.is_empty());
        assert!(parsed.blacklist.is_empty());
        assert!(matches!(parsed.filter_mode, ScopeFilterMode::Whitelist));
        assert_eq!(parsed.config.debug_message, "(original message: {original})");
    }

    #[test]
    fn rule_group_name_round_trips_and_defaults_when_missing() {
        let named: RuleGroup = serde_json::from_str(r#"{"id": 1, "name": "Morning"}"#).unwrap();
        assert_eq!(named.name, "Morning");
        let reparsed: RuleGroup = serde_json::from_value(serde_json::to_value(&named).unwrap()).unwrap();
        assert_eq!(reparsed.name, "Morning");

        let unnamed: RuleGroup = serde_json::from_str(r#"{"id": 2}"#).unwrap();
        assert_eq!(unnamed.name, "Unnamed Group");
    }

    #[test]
    fn rule_id_and_actions_round_trip_and_default_when_missing() {
        let legacy: Rule = serde_json::from_str(
            r#"{"rule_regex": "a", "rule_replacement": "b", "regex_normalize": false, "enabled": true,
                "chance_to_apply": 1.0, "order": 0, "group_id": 1}"#,
        )
        .unwrap();
        assert_eq!(legacy.id, 0);
        assert!(legacy.actions.is_empty());

        let timed: Rule = serde_json::from_str(
            r#"{"rule_regex": "a", "rule_replacement": "b", "regex_normalize": false, "enabled": true,
                "chance_to_apply": 1.0, "order": 0, "group_id": 1,
                "actions": [{"target": "gag.timer", "op": "add", "value": "5m", "after_message": false},
                            {"target": "gag.timer", "op": "add", "value": "5m"}]}"#,
        )
        .unwrap();
        assert_eq!(timed.actions[0].after_message, Some(false));
        assert_eq!(timed.actions[1].after_message, None);
        assert_eq!(timed.actions[1].limit, None);
        let limited: super::RuleAction =
            serde_json::from_str(r#"{"target": "pet.amount", "op": "increase", "value": 0.1, "limit": 0.6}"#).unwrap();
        assert_eq!(limited.limit, Some(0.6));
        let saved = serde_json::to_value(&timed).unwrap();
        assert!(saved["actions"][1].get("after_message").is_none(), "an unset choice isn't written");

        let with_actions: Rule = serde_json::from_str(
            r#"{"id": 4, "rule_regex": "a", "rule_replacement": "b", "regex_normalize": false, "enabled": true,
                "chance_to_apply": 1.0, "order": 0, "group_id": 1,
                "actions": [{"target": "gag.timer", "op": "add", "value": "5m"},
                            {"target": "rule.4.enabled", "op": "disable"}]}"#,
        )
        .unwrap();
        let reparsed: Rule = serde_json::from_value(serde_json::to_value(&with_actions).unwrap()).unwrap();
        assert_eq!(reparsed.id, 4);
        assert_eq!(reparsed.actions.len(), 2);
        assert_eq!(reparsed.actions[0].value, serde_json::json!("5m"));
        assert!(reparsed.actions[1].value.is_null());
    }
}
