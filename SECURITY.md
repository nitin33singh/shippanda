# Security policy

## Reporting a vulnerability

Please **don't** open a public issue for security problems.

Report them privately through GitHub instead: go to the [Security tab](https://github.com/nitin33singh/shippanda/security) and choose **Report a vulnerability**. You'll get a reply as soon as possible, usually within a week, and you'll be credited in the fix unless you'd rather not be.

Examples of what counts:

- ShipPanda printing a secret, a prompt or command output it should have hidden;
- any way for ShipPanda to send data off your machine;
- a crafted session log, CI file or config that makes ShipPanda run commands or write files it shouldn't.

## Supported versions

Fixes go into the latest release. Please upgrade with `npm i -g shippanda@latest`.
