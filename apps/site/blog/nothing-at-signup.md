---
title: Signing up asks for nothing.
date: 2026-10-14
summary: One random number, shown once. No name, no email, no phone.
---

Most apps open with a form. A name, an email, a phone number, a password you have probably used somewhere else. Hush opens with a number.

## What signup looks like

Create an account and Hush shows you your account number: 24 characters, in six groups of four. That is the whole signup. No name, no email, no phone.

The number is random. It carries 120 bits, drawn fresh for you, and it is not built from anything about you. So it says nothing about you.

You sign in by typing it back. Case doesn’t matter, dashes are optional, and an O reads as a zero.

## What Hush keeps

Not the number. Hush keeps a SHA-256 hash of it and checks your sign-in against that. 120 random bits are far too many to guess, so a plain hash is enough.

Your account record holds an id, that hash, when you joined, and when you confirmed you saved your number. There is no column for a name, an email or a phone. Not empty columns. No columns.

Sign-in follows the same rule:

- Hush stores a hash of each session token, never the token.
- A session lasts 30 days and renews while you use it.
- Errors never repeat your number back. A mistyped number and a made-up one get the same answer.

## Shown once

Your number appears once, right after signup. Copy it or download it, then keep it somewhere safe. A password manager is a good home.

Hush can’t show it to you again. It only has the hash, and a hash doesn’t run backwards.

## No email reset, by design

Lose the number and you lose the account. There is no “forgot password” link, because there is no email to send it to.

That is on purpose. An email reset means keeping your email address. It also means anyone who gets into your inbox can get into Hush. We would rather hold neither.

So before you sign out, Hush asks you to have your number ready. It is the only key there is.

## What it doesn’t cover

A signup without a name doesn’t make everything you do anonymous. Two things worth knowing:

- Your conversations and files are saved so your bots can work with them. Anything you write there can identify you.
- Bot replies come from third-party AI models, and bot computers run in the cloud. Those providers have their own privacy terms.

What Hush adds on top is short: no analytics, no tracking, and nothing at signup that points back to you.

One number. No profile. Keep it safe.
