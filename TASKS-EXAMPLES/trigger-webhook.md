# Handle incoming webhook (push)

Status: Pending
Agent: admin-assistant
Priority: Medium
Trigger: webhook
Trigger Token: change-me-to-a-long-random-secret

## Instructions

An external service POSTed to this task's webhook URL. The JSON body it sent is
injected above under "## Trigger Event" (and saved at _input/event.json) -- the
posted body is in `messages[0]`.

Read the payload and act on it (e.g. log a Stripe payment, file a GitHub issue
summary, forward a form submission). Save any output to this task's _output dir.

## How to wire it

This is a true PUSH trigger -- no polling. Point the external service at:

    POST https://<your-public-host>/api/triggers/hook/change-me-to-a-long-random-secret

The daemon maps the token in the URL to this task and fires it the instant the
request arrives. Use a long random token (it is the only auth on the endpoint).
Suitable for Stripe, GitHub, Telegram, Calendly, Typeform, or -- with the
producer side set up -- a Gmail Pub/Sub push subscription.
