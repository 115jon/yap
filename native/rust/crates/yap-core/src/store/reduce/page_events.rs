//! Changes that reached the store after a page was requested. Only the
//! rows are reconciled here. The live path already ran the user effects.

use super::{Dispatch, MessageLog, State};
use crate::store::threads::PanelOp;

impl State {
    pub(super) fn record_page_event(&mut self, event: &Dispatch) {
        use Dispatch::*;
        let channel = match event {
            MessageCreate(m) | MessagePin(m) => Some(&m.channel_id),
            MessagePatch(p) => p.channel_id.as_ref(),
            MessageDelete(d) => d.channel_id.as_ref(),
            MessageUnpin(u) => u.channel_id.as_ref(),
            ReactionAdd(e) | ReactionRemove(e) => e.channel_id.as_ref(),
            _ => return,
        };
        let pending = &mut self.pending;
        let mut record = |id, ch: &String| {
            if channel.is_none_or(|c| c == ch) {
                let events = pending.page_events.entry(id).or_default();
                events.push(event.clone());
            }
        };
        if let Some((id, ch)) = &pending.page {
            record(*id, ch);
        }
        for (id, (ch, ..)) in &pending.prefetch {
            record(*id, ch);
        }
        for (id, op) in &self.panels.pending {
            let channel = match op {
                PanelOp::Around { channel_id, .. }
                | PanelOp::Newer { channel_id }
                | PanelOp::Pins { channel_id }
                | PanelOp::Thread { channel_id, .. } => Some(channel_id),
                PanelOp::Refresh => self.active_channel.as_ref(),
                _ => None,
            };
            if let Some(ch) = channel {
                record(*id, ch);
            }
        }
    }
}

pub(super) fn created(events: &[Dispatch], id: &str) -> bool {
    events
        .iter()
        .any(|e| matches!(e, Dispatch::MessageCreate(m) if m.id == id))
}

impl MessageLog {
    pub(super) fn merge_events(
        &mut self,
        events: Vec<Dispatch>,
        previous: Option<&Self>,
        kept: usize,
    ) {
        use Dispatch::*;
        let old_row = |id: &str| previous.and_then(|log| log.get(id));
        // A delete wins even over a late echo, including detached replies.
        let mut seen = std::collections::HashSet::new();
        for event in &events {
            if let MessageDelete(d) = event {
                seen.insert(d.id.clone());
            }
        }
        // The prefix kept from the live log already counted replies.
        let mut counts = std::collections::HashMap::<String, i64>::new();
        for event in events {
            match event {
                MessageCreate(m) => {
                    if self.get(&m.id).is_some() || !seen.insert(m.id.clone()) {
                        continue;
                    }
                    if !self.has_more_after {
                        if let Some(id) = &m.reply_to_id {
                            *counts.entry(id.clone()).or_default() += 1;
                        }
                        self.insert_sorted(*m);
                    } else if let Some(id) = &m.reply_to_id {
                        if let (Some(row), Some(old)) = (self.get_mut(id), old_row(id)) {
                            // A detached page may already include the reply in its count.
                            row.reply_count += i64::from(old.reply_count > row.reply_count);
                        }
                    }
                }
                MessagePatch(p) => {
                    if let (Some(row), Some(old)) = (self.get_mut(&p.id), old_row(&p.id)) {
                        if old.content_revision > row.content_revision {
                            row.content.clone_from(&old.content);
                            row.content_revision = old.content_revision;
                            row.updated_at.clone_from(&old.updated_at);
                        }
                    }
                    self.patch(&p);
                }
                MessageDelete(d) => {
                    if let Some(id) = self.remove(&d.id).and_then(|(_, m)| m.reply_to_id) {
                        *counts.entry(id).or_default() -= 1;
                    }
                }
                ReactionAdd(ref e) | ReactionRemove(ref e) => {
                    let add = matches!(event, ReactionAdd(_));
                    self.react(&e.message_id, &e.emoji, &e.user_id, add);
                }
                MessagePin(m) => {
                    if let Some(row) = self.get_mut(&m.id) {
                        row.is_pinned = true;
                    }
                }
                MessageUnpin(u) => {
                    if let Some(row) = self.get_mut(&u.id) {
                        row.is_pinned = false;
                    }
                }
                _ => {}
            }
        }
        for (id, delta) in counts {
            if self.position(&id).is_some_and(|i| i >= kept) {
                if let Some(row) = self.get_mut(&id) {
                    row.reply_count = (row.reply_count + delta).max(0);
                }
            }
        }
    }
}
