import { readFile, writeFile } from 'node:fs/promises'

const source = new URL('../agent-surface.json', import.meta.url)
const output = new URL('../docs/agents.md', import.meta.url)
const { tools } = JSON.parse(await readFile(source, 'utf8'))
const rows = tools.map(({ name, scope, readOnly, clauses }) =>
  `| \`${name}\` | \`${scope}\` | ${readOnly ? 'Read' : 'Write'} | ${clauses.join(', ')} |`
)

const markdown = `# Cradle agent tools

<!-- Generated from agent-surface.json by node scripts/write-agent-docs.mjs. -->

Use the Business MCP endpoint at \`/mcp\`. It returns HTTP 401 with a
\`resource_metadata\` challenge before sign-in. With a scoped Business bearer
credential, use \`tools/list\` to discover the tools and their input schemas.
Follow the [Business pairing and policy guide](agent-door.md).

| Tool | Scope | Access | Contract clauses |
| --- | --- | --- | --- |
${rows.join('\n')}
`

if (process.argv.includes('--check')) {
  if (await readFile(output, 'utf8') !== markdown) {
    throw Error('docs/agents.md is out of date. Run node scripts/write-agent-docs.mjs.')
  }
} else {
  await writeFile(output, markdown)
}
