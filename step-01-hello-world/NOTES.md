# Step 01 - Hello World MCP Server
Student: Alisha Zehra

## Live MCP URL
https://learn-mcp-step-01.step-01-hello-world.workers.dev/mcp

## What I Built
- Minimal remote MCP server in TypeScript
- Deployed to Cloudflare Workers over Streamable HTTP
- No auth yet
- Used Cloudflare stateless createMcpHandler
- Used MCP SDK v2, not deprecated McpAgent class
- Handler created once at module level, factory builds new McpServer on every request

## Tools
1. greet - takes name, returns hello message
2. get_time - returns current time

## Verification by Alisha Zehra
- Ran `npm install` - 126 packages, 0 vulnerabilities
- Ran `npm run typecheck` - passed
- Ran `npx wrangler deploy` - deployed successfully
- Ran `curl -i <live-url>/mcp` - got HTTP 405 Method Not Allowed
- 405 means server is live, MCP expects POST not GET

## Reflection

This was my first real MCP server, and it taught me that a remote server is not just code on my laptop - it has to live somewhere, speak HTTP, and answer every request fresh.

The hardest part was not writing `greet` or `get_time`. It was trusting the deploy. When `curl` returned `405 Method Not Allowed`, I first thought I had broken something. Then I understood that 405 actually meant the server was live - MCP just expects POST, not GET. That one moment changed how I read errors: an error is not always a failure, sometimes it is the server telling me what it expects.

I also learned why the handler is created once and a new `McpServer` is built on every request. At first it felt like extra work, but now I see it keeps each request clean and stateless, which is what Cloudflare Workers need.

What I will do differently next time: I will test with a real MCP client earlier, not just with `curl`, so I can see the tools actually being called by a model.

What I will learn next: How to add real sign-in, so not everyone on the internet can call my tools - and how to keep state safely for one user.

## GitHub
https://github.com/alishazehra/learn-mcp-and-build
Tag: step-01-done
