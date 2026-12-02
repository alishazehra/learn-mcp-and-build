# Step 02 - State, Auth and D1
Live MCP URL: https://learn-mcp-step-02.step-01-hello-world.workers.dev/mcp

## What I Built
Added state to the server. Used a D1 database to save notes.
Added auth so each user can see only their own notes.

## Tools
- create_note - creates a new note
- list_notes - shows the user's own notes

## What I Learned
- How to create a table in D1
- How to keep data separate using org_id / user_id
- How auth prevents someone from seeing another user's data

## Test Results
- Logged in through Inspector and created a note; it appeared in the list.
- Another user's note was not visible.
