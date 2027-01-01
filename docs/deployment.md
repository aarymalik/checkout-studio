# Checkout Studio Deployment Guide

**Version:** 1.0

**Status:** Deployment & Operations Specification

---

# Overview

Checkout Studio must support reliable deployments across multiple environments while ensuring zero data loss, minimal downtime, and automated validation.

The deployment pipeline should be fully automated.

---

# Deployment Goals

- Zero downtime deployments
- Immutable builds
- Automated rollback
- Secure secrets management
- Repeatable deployments
- Infrastructure as Code
- Continuous Integration
- Continuous Delivery

---

# Environments

The project contains four environments.

```
Local

↓

Development

↓

Staging

↓

Production
```

---

# Local Development

Purpose

Developer environment.

URL

```
http://localhost:3000
```

Database

Local PostgreSQL

Redis

Local Redis

Storage

Local MinIO, or any S3-compatible store

Payments

Stripe Test Mode

---

# Development Environment

Purpose

Internal feature development.

Deployment

Automatic

Branch

```
develop
```

Database

Shared Development Database

Stripe

Test Mode

---

# Staging Environment

Purpose

QA and release verification.

Deployment

Automatic after merge to

```
main
```

Features

Production configuration

Test payments

Smoke testing

Lighthouse testing

Accessibility testing

---

# Production

Purpose

Customer-facing application.

Domain

```
https://app.checkoutstudio.com
```

Infrastructure

Vercel

PostgreSQL

Redis

S3-compatible object storage

Stripe Live

---

# Infrastructure

Frontend

- Vercel

Backend

- Next.js Route Handlers
- Server Actions

Database

- PostgreSQL

ORM

- Prisma

Transactional email

- Resend

Cache

- Upstash Redis

File Storage

- S3-compatible object storage, spoken over the S3 API with path-style
  addressing, so a self-hosted store works without wildcard DNS or a
  certificate per bucket

Payments

- Stripe (see [stripe-integration.md](./stripe-integration.md))

Analytics

- PostHog

Email

- Resend (future)

---

# Repository Strategy

```
main

develop

feature/*

release/*

hotfix/*

docs/*
```

Rules

main

Production only. Merges from release/* or hotfix/*.

develop

Integration branch.

feature

One feature per branch.

release

Stabilization for one release, cut from develop, merged to main.

hotfix

Urgent production fix, cut from main, merged back to develop the same day.

Full process: [contributing.md](./contributing.md) and [release-process.md](./release-process.md).

---

# Pull Request Flow

Feature Branch

↓

Open PR

↓

CI Runs

↓

Code Review

↓

Merge

↓

Deploy

---

# Continuous Integration

Every commit executes

```
pnpm install

pnpm lint

pnpm typecheck

pnpm test

pnpm build
```

Failures block merge.

---

# Continuous Deployment

Development

Automatic

Staging

Automatic

Production

Manual approval

---

# Build Process

1.

Install dependencies

↓

2.

Generate Prisma Client

↓

3.

Run TypeScript checks

↓

4.

Run ESLint

↓

5.

Run Unit Tests

↓

6.

Run Integration Tests

↓

7.

Run Build

↓

8.

Generate Production Bundle

↓

9.

Deploy

---

# Environment Variables

Never commit

```
.env
```

Use

```
.env.local

.env.development

.env.staging

.env.production
```

Secrets include

- Session signing secret
- Resend API key
- Stripe Keys
- Database URL
- Redis URL
- Object store credentials (`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`)
- Encryption Keys
- Webhook retry secret (`WEBHOOK_RETRY_SECRET`, renderer only)

---

# Scheduled Work

```
Every 5 minutes

POST https://<renderer>/api/webhooks/stripe/retry
Authorization: Bearer <WEBHOOK_RETRY_SECRET>
```

Drains the webhook backlog: the deliveries whose handlers failed the first time, retried on our own schedule rather than waiting for Stripe. See [stripe-integration.md](./stripe-integration.md) § Retry & Backlog.

Nothing breaks if a run is missed — a delivery stays due until something claims it, and the backoff schedule runs for about forty-six hours. What breaks if this is never configured is that a transient failure is never retried at all, so the endpoint existing is not the same as the retry working. Verify it after the first deployment of each environment.

Overlapping runs are safe. Two at once take different deliveries, and one that overruns holds what it claimed for five minutes. A missed run is also why the interval is minutes rather than hours: the first wait in the schedule is a minute, and a scheduler that fired hourly would make that wait an hour.

A response other than 200 should page nobody by itself, but a run reporting `abandoned` above zero means a handler went missing in a deploy, and that will not fix itself.

```
Hourly

POST https://<renderer>/api/reconciliation
Authorization: Bearer <WEBHOOK_RETRY_SECRET>
```

Checks that Stripe's charges and our orders agree, per [stripe-integration.md](./stripe-integration.md) § Reconciliation. The same secret as the retry endpoint, deliberately: both callers are our own scheduler reaching the same deployment, and a second secret would double what has to be rotated to separate two callers that are one.

**This is the check that catches a payment we never recorded.** Every other safeguard reduces the chance of divergence; this is the one that notices when they failed. An installation where it was never configured looks exactly like one where nothing has ever gone wrong — which is the failure the job exists to rule out, so it must not be the failure the schedule has. Verify it after the first deployment of each environment.

Hourly, not more often. A run reconciles the hour that closed five minutes ago, and two runs an hour apart tile exactly. Running it more frequently is safe but wasteful: windows overlap, and a discrepancy inside the overlap is recorded twice.

One run reconciles at most twenty-five accounts, least recently checked first. Watch `skipped` in the response. Zero means the sweep got through every connected account; persistently above zero means an installation has outgrown one run an hour, and accounts are being checked less often than the spec promises. That is the number to alert on, not the response status.

`orphans` above zero is the one that pages. It means a customer paid and we have no record of it.

A missed run is not self-healing, unlike the retry endpoint. An account skipped or failed goes to the front of the queue, but over the next hour — not the one it lost. A window nothing reconciled stays unreconciled.

---

# Database Deployment

Migration flow

```
Generate Migration

↓

Review

↓

Run on Staging

↓

Verify

↓

Run on Production
```

Never modify production schema manually.

---

# Backups

Database

Continuous point-in-time recovery (write-ahead log archiving), plus daily snapshots.

Point-in-time recovery is what meets the 15-minute data-loss target below; daily backups alone cannot.

Retention

30 days

Assets

Cloud storage redundancy.

Configuration

Git repository.

---

# Rollback Strategy

Application rollback

Redeploy previous build.

Database rollback

Not part of a release rollback. Migrations are expand-only within a release, so the previous build runs against the current database unchanged, per [release-process.md](./release-process.md).

Restoring a backup is a disaster-recovery action, never a rollback step: it would discard every order, draft, and publish since the backup was taken.

---

# Monitoring

Telemetry, SLOs, dashboards, and alerting are defined in [observability.md](./observability.md).

Monitor

- Application uptime
- Response time
- Errors
- Database health
- Queue health
- Payment failures

Integrations

- Sentry — errors and performance
- PostHog — product analytics
- Uptime monitoring — external checks against `/api/health`

Required by Phase 21. Specified in [observability.md](./observability.md).

---

# Logging

Structured logs only.

Every request includes

- Request ID
- User ID
- Project ID
- Timestamp
- Duration

Never log

Passwords

Tokens

Payment details

Personal information

---

# Error Reporting

Production errors

↓

Captured

↓

Reported

↓

Alert created

↓

Assigned

---

# Health Checks

Expose

```
/api/health
```

Returns

```json
{
  "status": "healthy",
  "database": "connected",
  "redis": "connected",
  "stripe": "available",
  "version": "1.0.0"
}
```

---

# Cache Strategy

Redis

Session cache

Editor cache

Published schema cache

CDN

Images

Fonts

Static assets

Browser Cache

Static resources

---

# Image Optimization

Use Next.js Image.

Automatically

Compress

Resize

Lazy load

Modern formats

---

# Security Headers

Enable

- CSP
- HSTS
- X-Frame-Options
- X-Content-Type-Options
- Referrer-Policy
- Permissions-Policy

---

# SSL

HTTPS required.

HTTP redirects automatically.

Certificates managed by Vercel.

---

# Publish Workflow

Editor

↓

Save Revision

↓

Validate

↓

Publish

↓

Invalidate Cache

↓

Generate Static Output

↓

Available Worldwide

---

# Release Process

Versioning, release gates, canary rollout, rollback, and hotfixes are defined in [release-process.md](./release-process.md).

1.

Merge to main

↓

2.

CI passes

↓

3.

Deploy to staging

↓

4.

Smoke tests

↓

5.

Manual approval

↓

6.

Deploy production

↓

7.

Monitor

---

# Smoke Tests

Verify

- Login
- Dashboard
- Editor
- Save
- Publish
- Stripe Checkout
- Public Checkout
- Order Creation

---

# Disaster Recovery

Database failure

↓

Restore latest backup

↓

Verify integrity

↓

Resume service

Target Recovery Time

< 30 minutes

Target Data Loss

< 15 minutes

---

# Versioning

Semantic Versioning

```
MAJOR.MINOR.PATCH
```

Example

```
1.0.0
```

---

# Feature Flags

All experimental features

Must be behind feature flags.

Allows

- Internal testing
- Gradual rollout
- Instant disable

---

# Deployment Checklist

Before Production

✓ Build passes

✓ Tests pass

✓ Migrations verified

✓ Stripe Live Mode verified

✓ Environment variables verified

✓ Health checks passing

✓ Accessibility verified

✓ Lighthouse ≥95

✓ Backups verified

✓ Monitoring active

---

# Maintenance

Scheduled maintenance

Communicated in advance.

Deployments should avoid peak traffic hours.

---

# Engineering Principles

Deployments must be repeatable.

Infrastructure should be automated.

Recovery should be documented.

Production should always be observable.

Every deployment should increase confidence, not risk.
