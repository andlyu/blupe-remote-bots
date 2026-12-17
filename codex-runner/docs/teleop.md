# Teleop/Skydive page

`/skydive/` lists the ways a person can move the arms: Keyboard, Drag and Numbers. It is a static page in
`static/teleop/`, served by `HostedRunner` in `playground.py`, with the look of [Hosted Works](hosted-works.md)
(it uses that gallery's stylesheet). It never opens a robot session.

The pages used to be at `/teleop/`, which now redirects. The files (`static/teleop/`) and the addresses the pages call
(`/teleop/api/`, `/teleop/video/`, `/teleop/submit`) keep that name.

An approach without a website is a plain card marked "Coming soon". To add its website, follow the comment in
`static/teleop/index.html`. The thumbnails are screenshots of the live
sites (1280 x 599 window, scrolled 70 px, saved at 1200 x 562); retake them when a site changes.

The **Add yours** card explains the integration harness and takes a website and an email for approval. Only BluPe's
website keeps submissions: `apps/blupe_web/site_submissions.py` in blupe-evals stores them, and is where they are
reviewed. A local runner answers the form with the public address. Approving does not add a card; do that in the page.

Production serves this page as static files from `/etc/caddy/hosted-works.Caddyfile`, without restarting the robot backend.
