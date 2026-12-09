/**
 * The `--help` half of the command standard (test/cli-help.test.js): asking for help is
 * not a mistake, so it prints the usage on STDOUT and exits 0 -- and it must run before
 * the command resolves a data root, reads a file or writes one. A usage MISTAKE still
 * goes to stderr with exit 2, in the command itself.
 *
 * @param {string} usage the command's one usage text, also used for its own errors
 * @param {string[]} [args] arguments after the script name
 */
export function exitOnHelp(usage, args = process.argv.slice(2)) {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(usage.endsWith('\n') ? usage : `${usage}\n`);
    process.exit(0);
  }
}
