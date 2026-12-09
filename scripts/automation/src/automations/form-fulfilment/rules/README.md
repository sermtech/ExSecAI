# form-fulfilment -- what you must fill in before arming

Someone fills in a form on the website, a notification mail reaches your inbox, and this
automation reads it, records the client, downloads that product's file from Drive and STAGES a
Gmail DRAFT to the client with the file attached. It only ever DRAFTS (`gmail-draft` with an
attachment); the plan shows no `gmail-send`. Nothing reaches a client until you press send.

## Placeholders (nothing here is a guess)

1. **The trigger.** `Trigger Match:` in the task file is a PLACEHOLDER. You have not said which
   form plugin sends the notification or to which inbox (backlog W2, unanswered), so set it to
   a Gmail query that matches ONLY that notification, for example
   `from:(wordpress@yoursite.org) subject:(New form entry)`. A too-wide query makes every
   matching mail look like an order (the model is told to leave a field empty rather than
   invent it, and the run stops on an empty address or an unknown product, but do not rely on
   that).
2. **`rules/form.md`** describes the notification mail. It is a placeholder; edit it to match.
3. **`data/products.csv`** ships with ONE row marked EXAMPLE. Add one row per product:
   `product` (exactly what the form sends, case and spacing count), `drive_file_id` (from the
   file's Drive address), `template` (a file `templates/<template>.md`), `attachment_name` (the
   name the client sees, for example `Guide.pdf`) and `subject`.
4. **`templates/`** ships one EXAMPLE template. Write one per product. Inside it you may use
   `{{ extract.name }}`, `{{ extract.email }}`, `{{ product.product }}`, `{{ product.subject }}`.

## What stops a run (by design, before anything is drafted)

- The product the form named is not in `data/products.csv`: the run fails naming the product.
  The mail is NOT marked done, so the next poll tries it again and fails again until you add
  the row. That is deliberate: no order is silently lost. Expect the same failure every poll.
- The product's row still contains EXAMPLE in `drive_file_id` or `attachment_name`, or has an
  empty file id, template or attachment name: the run stops. So a real client can never be
  mailed the placeholder file or the placeholder text, and the shipped example row can never
  fire.
- The extracted email has no "@": the run stops.
- A missing template file, or a Drive download that fails, fails the run by name.

## What a run does, per notification mail

Read the mail, ask the model for name, email and product, look the product up, download its
file from Drive into this run's folder, fill the product template, stage the draft with the file
attached, add or update the client in `data/clients.csv` (one row per email address: a returning
client is updated, never duplicated) and append a line to `data/communications.csv`. Then you
get one Telegram summary per run.

## Open questions from the backlog (W2), still yours

- Is this a free lead magnet or a purchase? The `wff-site` skill records three $47 WooCommerce
  downloadable products. If these are purchases, WooCommerce already delivers the file and this
  workflow DUPLICATES it: the client would receive the file twice. Decide before arming.
- Which form plugin and inbox (see Placeholder 1).
- Draft first or send? This template drafts only. Backlog recommendation: draft for the first
  two weeks. Switching to send would be the first `gmail-send` this engine has; it is a
  deliberate change to the graph and the plan, not a setting.

## Things to know

- The client's address is whatever was typed into the form. Anyone can type any address, so
  read each draft before sending.
- The model is used only to read the name, email and product out of the notification.
- `data/*.csv` open in Excel. A cell starting with `=`, `+`, `-` or `@` is run as a formula
  there, and these cells come from a public form: treat a spreadsheet you share with care.
- The draft is written at most once per notification. `communications.csv` gets one line per
  run of that mail.
