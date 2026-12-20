---
name: meta-community
description: Community management for Facebook Pages and Instagram via the meta MCP server — comment triage and replies, DM inbox workflows, review/rating responses, automated greeting/away/instant replies, and blocked-user management. Use when the user asks to check/respond to comments, manage messages or DMs, handle reviews, set up auto-replies, or clean up spam.
---

## Meta Community — moderation & messaging

### Overview

Keep the page's inbox clean and on-brand. Covers comments on posts (FB + IG), Messenger/IG DMs, page ratings/reviews, automated responses, and blocks. Read `.agents/meta-context.md` first for the right page/IG IDs and voice.

### Comment triage

1. **Fetch:** `meta_get_posts` (recent page posts) → `meta_get_post_comments` per post; for IG: `meta_get_instagram_media` → `meta_get_instagram_comments` (and `meta_get_instagram_comment_replies` for threads).
2. **Classify each comment:** question / praise / complaint / spam / hostile. Prioritize questions and complaints — they need answers; praise gets a like (`meta_like_object`) or short thanks.
3. **Draft replies** in brand voice from context file. For complaints: acknowledge, take it private ("напиши в директ"), never argue publicly.
4. **Approve → act:** `meta_reply_post_comment` / `meta_reply_instagram_comment`. For spam or abuse: `meta_delete_comment` / `meta_delete_instagram_comment`, or `meta_hide_comment` / `meta_hide_instagram_comment` (hides from public, author still sees it — softer option).
5. **IG comment settings:** `meta_toggle_instagram_comments` to disable comments on specific media if needed.

### DM triage (Messenger + IG)

- **List conversations:** `meta_get_page_conversations` (FB) / `meta_get_instagram_conversations` (IG). Read messages with `meta_get_conversation_messages` / `meta_get_instagram_messages`.
- **Classify:** booking/collab request / question / complaint / spam / media-only.
- **Reply:** `meta_send_page_message` / `meta_send_instagram_message` (text) or `meta_send_instagram_media_message` (IG media). For bookings/collabs, collect details (date, format, budget range) before promising anything.
- **Escalate to human** anything about money, legal, or interpersonal conflict — draft a holding reply and flag it.

### Reviews & ratings

- `meta_get_page_ratings` — check current rating/recommendation score periodically.
- Respond to negative reviews publicly-but-briefly: acknowledge + invite to DM. Don't offer refunds/compensation publicly.

### Automated responses (set once, forget)

Configure in page settings so the human isn't answering at 3am:

- `meta_set_greeting` — instant greeting for new conversations
- `meta_set_away_message` — outside-hours auto-reply with expected response time
- `meta_set_instant_reply` — FAQ-style instant replies
- Check current config: `meta_get_page_automated_responses`

Keep auto-replies short, in brand voice, and always include "мы ответим в рабочее время" if applicable. Never let auto-replies promise specifics (discounts, dates).

### Spam & safety

- `meta_get_blocked_users` / `meta_block_user` — block repeat offenders.
- Visitor posts & tags: `meta_get_visitor_posts` and `meta_get_page_tagged` are **dead** (deprecated for New Pages / missing `pages_read_engagement`) — check tagged content in the Page UI instead; hide/delete via `meta_delete_comment` / `meta_hide_comment` where possible.
- Mass-reporting or brigading → pause replies, document, escalate to human. Don't feed trolls.

### Report format

When asked "что там в комментах/директе?" deliver:

1. Counts: X unanswered comments, Y unread conversations, Z negative items
2. Top items needing action, each with a drafted reply
3. What you already handled vs. what needs approval

Never auto-send replies to DMs or delete comments without approval — drafts first, always.
