-- Amazon Nova web search on Bedrock backs up the Claude search (owner, 2026-12-09). It books its own spend here,
-- against its own daily and monthly caps, paid from the AWS credit.
alter table hosted_hunt_spend drop constraint if exists hosted_hunt_spend_provider_check;
alter table hosted_hunt_spend add constraint hosted_hunt_spend_provider_check check (provider in ('claude', 'apify', 'nova'));
