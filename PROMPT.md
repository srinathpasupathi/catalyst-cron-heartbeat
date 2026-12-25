# Setup prompt

Open this folder in a coding agent on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this heartbeat monitor in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Ask me where the jobs run that I want to watch. If they run in the same project, tell me why that is a bad idea.
3. Run npm run setup and npm test. Stop if a test fails.
4. Run catalyst init for that project. Keep the existing catalyst.json.
5. Create the three tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that job_name, ping_hash, outage_key and lock_name are unique columns, and that the App User role has no permissions on the tables.
6. Ask me for the sender and the addresses for alerts. The sender must be verified under Mail in the console.
7. Ask me to run npm run new-key twice in my own terminal, to keep both keys in my password manager, and to give you only the two hashes.
8. Copy both catalyst-config.example.json files to catalyst-config.json in the same folders and fill them in. Do not commit them.
9. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:heartbeat,functions:check_heartbeats
10. Guide me through the job pool and the 5 minute cron in the console, as in README.md.
11. Help me test the alarm with a job that has every_minutes 1 and grace_minutes 0, and delete it afterwards.
12. For each real job, ask how often it runs, in which time zone and how long it takes. Suggest every_minutes and grace_minutes with the table in README.md, and give me the curl line to add.
```
