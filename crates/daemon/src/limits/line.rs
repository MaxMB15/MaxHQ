// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The fair line new turns wait in while memory is short: in the order
//! they came, across agents, with one place per agent however many
//! messages it has waiting.

use maxhq_protocol::ids::AgentId;

/// The line, holding each waiting agent's messages as `T`.
#[derive(Debug)]
pub struct Line<T> {
    places: Vec<(AgentId, Vec<T>)>,
}

impl<T> Default for Line<T> {
    fn default() -> Self {
        Self { places: Vec::new() }
    }
}

impl<T> Line<T> {
    /// Adds a message for `agent`, behind those already in line. An agent
    /// already waiting keeps its place.
    pub fn push(&mut self, agent: AgentId, message: T) {
        match self
            .places
            .iter_mut()
            .find(|(waiting, _)| *waiting == agent)
        {
            Some((_, messages)) => messages.push(message),
            None => self.places.push((agent, vec![message])),
        }
    }

    /// Whether `agent` waits.
    pub fn has(&self, agent: AgentId) -> bool {
        self.places.iter().any(|(waiting, _)| *waiting == agent)
    }

    /// The place `agent` waits at, 1 for next.
    pub fn place(&self, agent: AgentId) -> Option<u32> {
        let index = self
            .places
            .iter()
            .position(|(waiting, _)| *waiting == agent)?;
        u32::try_from(index + 1).ok()
    }

    /// How many agents wait.
    pub fn len(&self) -> usize {
        self.places.len()
    }

    /// Takes `agent` out of the line with its messages, as Start now does.
    pub fn take(&mut self, agent: AgentId) -> Option<Vec<T>> {
        let index = self
            .places
            .iter()
            .position(|(waiting, _)| *waiting == agent)?;
        Some(self.places.remove(index).1)
    }

    /// Takes out the first of `agent`'s messages `pick` chooses, as a
    /// cancel does. The agent leaves the line with its last one.
    pub fn take_one(&mut self, agent: AgentId, pick: impl Fn(&T) -> bool) -> Option<T> {
        let index = self
            .places
            .iter()
            .position(|(waiting, _)| *waiting == agent)?;
        let messages = &mut self.places[index].1;
        let message = messages.remove(messages.iter().position(pick)?);
        if messages.is_empty() {
            self.places.remove(index);
        }
        Some(message)
    }

    /// Takes the first agent in line that may start now, as `blocked`
    /// says, with its messages.
    pub fn next(&mut self, blocked: impl Fn(AgentId) -> bool) -> Option<(AgentId, Vec<T>)> {
        let index = self.places.iter().position(|(agent, _)| !blocked(*agent))?;
        Some(self.places.remove(index))
    }

    /// Drops the agents `keep` doesn't keep, with their messages.
    pub fn retain(&mut self, keep: impl Fn(AgentId) -> bool) {
        self.places.retain(|(agent, _)| keep(*agent));
    }

    /// Every message in line, for each agent.
    pub fn iter(&self) -> impl Iterator<Item = (AgentId, &T)> {
        self.places
            .iter()
            .flat_map(|(agent, messages)| messages.iter().map(move |message| (*agent, message)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> AgentId {
        AgentId::derive(&format!("agent-{n}"))
    }

    #[test]
    fn turns_start_in_the_order_they_came_one_place_per_agent() {
        let mut line = Line::default();
        line.push(id(1), "a1");
        line.push(id(2), "b1");
        line.push(id(1), "a2");
        line.push(id(3), "c1");
        assert_eq!(line.len(), 3);
        assert_eq!(line.place(id(1)), Some(1));
        assert_eq!(line.place(id(2)), Some(2));
        assert_eq!(line.place(id(3)), Some(3));
        assert_eq!(line.next(|_| false), Some((id(1), vec!["a1", "a2"])));
        assert_eq!(line.place(id(2)), Some(1), "everyone moves up");
        assert_eq!(line.next(|_| false), Some((id(2), vec!["b1"])));
        assert_eq!(line.next(|_| false), Some((id(3), vec!["c1"])));
        assert_eq!(line.next(|_| false), None);
    }

    #[test]
    fn a_held_agent_keeps_its_place_while_the_next_goes() {
        let mut line = Line::default();
        line.push(id(1), "a");
        line.push(id(2), "b");
        assert_eq!(line.next(|agent| agent == id(1)), Some((id(2), vec!["b"])));
        assert_eq!(line.place(id(1)), Some(1));
        assert_eq!(line.next(|_| true), None);
    }

    #[test]
    fn start_now_skips_the_line() {
        let mut line = Line::default();
        line.push(id(1), "a");
        line.push(id(2), "b");
        line.push(id(3), "c");
        assert_eq!(line.take(id(3)), Some(vec!["c"]));
        assert!(!line.has(id(3)));
        assert_eq!(line.take(id(3)), None);
        assert_eq!(line.place(id(2)), Some(2));
    }

    #[test]
    fn a_cancel_takes_one_message_and_the_last_takes_the_place() {
        let mut line = Line::default();
        line.push(id(1), "a1");
        line.push(id(1), "a2");
        line.push(id(2), "b");
        assert_eq!(line.take_one(id(1), |m| *m == "a2"), Some("a2"));
        assert_eq!(line.place(id(1)), Some(1));
        assert_eq!(line.take_one(id(1), |m| *m == "zz"), None);
        assert_eq!(line.take_one(id(1), |m| *m == "a1"), Some("a1"));
        assert!(!line.has(id(1)));
        assert_eq!(line.place(id(2)), Some(1));
    }
}
