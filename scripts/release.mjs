import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'))
const notes = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m)
  .find(section => section.startsWith(version + ' - '))?.split('\n').slice(1).join('\n').trim()
if (!notes) throw new Error('Missing release notes for ' + version)
copyFileSync(name + '-' + version + '.tgz', name + '.tgz')
writeFileSync('release-notes.md', notes + '\n')
