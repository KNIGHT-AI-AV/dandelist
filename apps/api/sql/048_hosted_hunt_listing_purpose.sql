-- Dandy's home and car searches find listing pages through the hosted search when ordinary chat has no web search (DL-7).
alter table hosted_hunt_spend drop constraint if exists hosted_hunt_spend_purpose_check;
alter table hosted_hunt_spend add constraint hosted_hunt_spend_purpose_check check (purpose in ('photo', 'santa', 'listing'));
