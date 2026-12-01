// Every string and command on Cradle's Run page (run-cradle.com/run).
import type { RunData } from '../base/run-site'

export const run: RunData = {
  name: 'Cradle',
  repository: 'https://github.com/just-every/run-cradle',
  clone: 'npx -y @runeditrun/rer dev just-every/run-cradle',
  folder: 'run-cradle',
  requirements: 'Runs on macOS, Linux or Windows with WSL2. Rer installs the pinned Node and pnpm for you. For a checkout installed with pnpm, run rer setup before the first rer dev. To host it, deploy with OWNER_EMAIL; rer claims that owner automatically, then you sign in by email. No manual setup token is needed.',
  licence: 'MIT',
  docs: true,
  hosted: [],
}
