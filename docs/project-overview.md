# Project Overview

## Summary

Glint is an analytics tool targeted at SMB customers (up to 200 employees). The bet is this segment is going to become a growing sector as more and more people start smaller companies that are more capable with the advent of AI.

Glint is focused on:
1. Visibility into datasets via one-off queries and dashboards.
2. Alerting with SLO-type configurations.
3. Connects to business intelligence, event tracking, technical telemtry etc.
4. AI-first, using AI tools to configure the tool and navigate your data.

## Problems to Solve

1. With everyone querying AI tools, it's hard to validate and ensure the correct data is being returned. We want to encourage people to self serve, but must introduce the right amount of context and guardrails to ensure everyone is getting the correct results.

## Glint vs. Metabase

Drawbacks in Metabase that I'm looking to solve:
1. Folder management is tricky for users to navigate.
2. Charts are powerful but limited (with AI tools, we can maximize chart configurability without worrying about user overload)
3. Not designed for funnels (amplitude-style event tracking and monitoring).
4. MCP is good, native AI integration is not as good (I need to try this again).

## How does this go hand-in-hand with AI-built websites?

VIbecoded websites are great to start and prototype. They give users a better understanding of what they are trying to do. However, it isn't a long term solution. It requires more maintenance, and can become overly complicated to manage as more functionality is added.

Glint is meant to provide a world for decentralized querying with more powerful options than Metabase to create dashboards and charts that exactly fits what you are trying to do. We'll leverage AI to create as many supported components as possible to ensure what you can think of can be practically built.

## Workflows

### Data Browsing (Charts, Dashboards)

Via AI or Glint, you can ask a question and be returned a chart.

### AI Context

Glossary, Metrics, Segments, Business Rule, Verified Example, Org Context.

Glossary -> Biz terms.
Metrics -> timeframed base root SQL queries to return the same results.
Segments -> Filter to apply on tables to target a specific cohort.
Validation -> Values for particular timeframes that AI can use to verify data output.
Org Context -> Information about the business that is useful to know when querying data.

When you query with AI, it uses this information to bolster the response and get the right information correctly and quickly.