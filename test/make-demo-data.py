#!/usr/bin/env python3
"""Build made-up demo data for the offline test page (test/data.js and test/data.json).

The data imitates a small personal knowledge base: journal days, notes, books,
people, media, projects and ideas, with links between them. Nothing in it comes
from a real workspace. Run it from anywhere:  python3 test/make-demo-data.py
"""
import json
import random
from pathlib import Path

rng = random.Random(42)
ALPHA = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def gid():
    return "1" + "".join(rng.choice(ALPHA) for _ in range(25))


COLLS = [("Journal", True), ("Notes", False), ("Books", False), ("People", False),
         ("Media", False), ("Projects", False), ("Ideas", False)]
collections = [{"guid": gid(), "name": n, "icon": "", "journal": j} for n, j in COLLS]
CG = {c["name"]: c["guid"] for c in collections}
records, edges, tags = [], [], {}
by_name = {}


def rec(coll, name, guid=None):
    r = {"guid": guid or gid(), "name": name, "coll": CG[coll]}
    records.append(r)
    by_name[name] = r["guid"]
    return r["guid"]


def link(src, *targets):
    for t in targets:
        edges.append([by_name[src], by_name[t]])


def tag(name, *t):
    tags.setdefault(by_name[name], []).extend(t)


PEOPLE = ["Richard Feynman", "Ada Lovelace", "Charles Babbage", "Marie Curie", "Alan Turing",
          "Claude Shannon", "Carl Sagan", "Daniel Kahneman", "James Clear", "Cal Newport",
          "James Gleick", "Walter Isaacson", "Jimmy Soni", "Andrew Hodges", "Sönke Ahrens",
          "Richard Hamming", "Douglas Hofstadter", "David Epstein", "Richard Rhodes", "Kurt Gödel"]
for p in PEOPLE:
    rec("People", p)

BOOKS = {
    "Surely You're Joking, Mr. Feynman!": ["Richard Feynman"],
    "The Feynman Lectures on Physics": ["Richard Feynman"],
    "Thinking, Fast and Slow": ["Daniel Kahneman"],
    "Atomic Habits": ["James Clear"],
    "Deep Work": ["Cal Newport"],
    "Cosmos": ["Carl Sagan"],
    "Pale Blue Dot": ["Carl Sagan"],
    "The Information": ["James Gleick"],
    "The Innovators": ["Walter Isaacson"],
    "A Mind at Play": ["Jimmy Soni"],
    "Alan Turing: The Enigma": ["Andrew Hodges"],
    "How to Take Smart Notes": ["Sönke Ahrens"],
    "The Art of Doing Science and Engineering": ["Richard Hamming"],
    "Gödel, Escher, Bach": ["Douglas Hofstadter"],
    "Range": ["David Epstein"],
    "The Making of the Atomic Bomb": ["Richard Rhodes"],
}
for b, authors in BOOKS.items():
    rec("Books", b)
    link(b, *authors)

MEDIA = {
    "Fun to Imagine (Feynman, BBC 1983)": ["Richard Feynman"],
    "You and Your Research (Hamming talk)": ["Richard Hamming"],
    "The Feynman Technique explained": [],
    "Information theory in 10 minutes": ["Claude Shannon"],
    "Interview: Cal Newport on focus": ["Cal Newport"],
    "Lecture: The Analytical Engine": ["Charles Babbage", "Ada Lovelace"],
    "Documentary: Codebreakers of Bletchley Park": ["Alan Turing"],
    "Podcast: Habits that stick": ["James Clear"],
    "Talk: Range in a specialized world": ["David Epstein"],
    "Video: What is entropy?": [],
}
for m, people in MEDIA.items():
    rec("Media", m)
    if people:
        link(m, *people)

NOTES = ["Feynman technique", "Zettelkasten", "Spaced repetition", "Deep work", "Habit stacking",
         "First principles", "Information theory", "Entropy", "Analytical Engine", "Turing machine",
         "Radioactivity", "Quantum electrodynamics", "Cognitive biases", "System 1 and System 2",
         "Note-taking workflow", "Reading list", "Weekly review", "Learning in public",
         "Scientific method", "Mental models", "Atomic theory", "Electricity basics",
         "Cryptography", "Enigma machine", "Bletchley Park", "Pomodoro", "Curiosity",
         "Ada Lovelace's notes on the Engine", "Incompleteness theorems", "Strange loops",
         "Generalists vs specialists", "Questions to explore", "Unsorted scraps", "Old meeting template"]
for n in NOTES:
    rec("Notes", n)

NOTE_LINKS = {
    "Feynman technique": ["Richard Feynman", "Learning in public"],
    "Zettelkasten": ["How to Take Smart Notes", "Note-taking workflow", "Spaced repetition"],
    "Spaced repetition": ["Note-taking workflow"],
    "Deep work": ["Deep Work", "Cal Newport", "Pomodoro", "Weekly review"],
    "Habit stacking": ["Atomic Habits", "James Clear", "Weekly review"],
    "First principles": ["Mental models"],
    "Information theory": ["Claude Shannon", "A Mind at Play", "The Information", "Cryptography"],
    "Entropy": ["Information theory", "Video: What is entropy?"],
    "Analytical Engine": ["Charles Babbage", "Ada Lovelace", "The Innovators", "Turing machine"],
    "Turing machine": ["Alan Turing", "Incompleteness theorems", "Alan Turing: The Enigma"],
    "Radioactivity": ["Marie Curie", "Atomic theory", "The Making of the Atomic Bomb"],
    "Quantum electrodynamics": ["Richard Feynman", "The Feynman Lectures on Physics", "Atomic theory"],
    "Cognitive biases": ["Thinking, Fast and Slow", "System 1 and System 2", "Mental models"],
    "System 1 and System 2": ["Daniel Kahneman", "Thinking, Fast and Slow"],
    "Note-taking workflow": ["Zettelkasten", "Reading list"],
    "Reading list": ["How to Take Smart Notes", "Range"],
    "Learning in public": ["Feynman technique"],
    "Scientific method": ["Carl Sagan", "Cosmos", "Curiosity", "Pale Blue Dot"],
    "Mental models": ["Cognitive biases"],
    "Atomic theory": ["Electricity basics", "Radioactivity"],
    "Electricity basics": ["The Feynman Lectures on Physics"],
    "Cryptography": ["Enigma machine", "Alan Turing"],
    "Enigma machine": ["Bletchley Park", "Alan Turing"],
    "Bletchley Park": ["Alan Turing", "Documentary: Codebreakers of Bletchley Park"],
    "Curiosity": ["Carl Sagan"],
    "Ada Lovelace's notes on the Engine": ["Ada Lovelace", "Analytical Engine", "Lecture: The Analytical Engine"],
    "Incompleteness theorems": ["Kurt Gödel", "Gödel, Escher, Bach", "Strange loops"],
    "Strange loops": ["Douglas Hofstadter", "Gödel, Escher, Bach"],
    "Generalists vs specialists": ["Range", "David Epstein", "Talk: Range in a specialized world", "Mental models"],
    "Questions to explore": ["Strange loops", "Incompleteness theorems"],
}
for src, tgts in NOTE_LINKS.items():
    link(src, *tgts)
# "Unsorted scraps" and "Old meeting template" stay orphans on purpose.

PROJECTS = {
    "Learn physics from scratch": ["The Feynman Lectures on Physics", "Electricity basics", "Feynman technique"],
    "Build a Zettelkasten": ["Zettelkasten", "How to Take Smart Notes", "Note-taking workflow"],
    "Blog series: history of computing": ["Analytical Engine", "Turing machine", "The Innovators"],
    "Morning routine": ["Habit stacking", "Deep work", "Pomodoro"],
    "Read 24 books this year": ["Reading list"],
}
for p, tgts in PROJECTS.items():
    rec("Projects", p)
    link(p, *tgts)

IDEAS = {
    "App: spaced repetition for quotes": ["Spaced repetition", "Zettelkasten"],
    "Essay: Babbage and Lovelace": ["Charles Babbage", "Ada Lovelace", "Blog series: history of computing"],
    "Explain entropy with coffee": ["Entropy"],
    "Reading group on GEB": ["Gödel, Escher, Bach", "Strange loops"],
    "Talk: what Hamming got right": ["You and Your Research (Hamming talk)", "The Art of Doing Science and Engineering", "Generalists vs specialists"],
    "Map of my mental models": ["Mental models"],
}
for i, tgts in IDEAS.items():
    rec("Ideas", i)
    link(i, *tgts)

# Journal days: each one is about a single topic and links to 1-2 pages from it,
# so the graph forms readable clusters instead of a hairball.
TOPICS = {
    "physics": ["The Feynman Lectures on Physics", "Electricity basics", "Atomic theory", "Quantum electrodynamics",
                "Learn physics from scratch", "Radioactivity"],
    "computing": ["Analytical Engine", "Turing machine", "Information theory", "Blog series: history of computing",
                  "Enigma machine", "The Innovators"],
    "notes": ["Zettelkasten", "Note-taking workflow", "Build a Zettelkasten", "Spaced repetition"],
    "focus": ["Deep work", "Habit stacking", "Morning routine", "Pomodoro", "Weekly review"],
    "mind": ["Cognitive biases", "Mental models", "Strange loops", "Generalists vs specialists"],
}
DAYS = ["Mon Oct 5", "Wed Oct 7", "Fri Oct 9", "Mon Oct 12", "Wed Oct 14", "Mon Oct 19", "Thu Oct 22",
        "Mon Oct 26", "Fri Oct 30", "Tue Nov 3", "Mon Nov 9", "Fri Nov 13", "Wed Nov 18", "Mon Nov 23"]
topic_names = list(TOPICS)
for n, day in enumerate(DAYS):
    rec("Journal", day, guid="S-%s-P000000000-0-2026%04d" % (CG["Journal"], 1005 + n))
    link(day, *rng.sample(TOPICS[topic_names[n % len(topic_names)]], rng.randint(1, 2)))
    if rng.random() < 0.3:
        tag(day, "#task")

for name in ["Surely You're Joking, Mr. Feynman!", "Pale Blue Dot", "Curiosity", "Deep work"]:
    tag(name, "#quote")
for name in ["Atomic theory", "Electricity basics", "Quantum electrodynamics", "Radioactivity", "Entropy"]:
    tag(name, "#physics")
for name in ["Analytical Engine", "Turing machine", "Information theory", "Cryptography"]:
    tag(name, "#computing")
tag("Questions to explore", "#todo")

data = {"collections": collections, "records": records, "edges": edges, "tags": tags}
here = Path(__file__).resolve().parent
(here / "data.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
(here / "data.js").write_text("window.GV_TEST_DATA=" + json.dumps(data, ensure_ascii=False) + ";\n", encoding="utf-8")
print(f"{len(records)} pages, {len(edges)} links, {len(tags)} tagged pages")
