#!/usr/bin/env python3
"""
Script to kill processes running on a specific port.
Usage: python kill-ports.py [--port PORT] [--force]
Default port: 3001
"""

import argparse
import subprocess
import sys
import os
import signal


def find_processes_on_port(port):
    """Find all processes running on the specified port. Returns list of (pid, details) tuples."""
    processes = []

    if sys.platform == "win32":
        try:
            output = subprocess.check_output(
                f'netstat -ano | findstr :{port}',
                shell=True,
                stderr=subprocess.STDOUT,
                text=True
            )

            for line in output.strip().split('\n'):
                parts = line.split()
                # TWO over-matches to filter, both verified against real netstat
                # output on 2026-08-24 with a listener on 3001 and three open
                # connections to it (8 matching rows).
                #
                # 1. `findstr :3001` is a SUBSTRING match, so it also matches a
                #    listener on :30011. Require the LOCAL address to end with
                #    the port.
                # 2. Every connection TO the port matches as well, and on those
                #    rows the last column is the CLIENT's pid -- 4 of those 8
                #    rows carried the client's pid and one TIME_WAIT row carried
                #    pid 0. Killing them takes out the browser talking to the
                #    server this was asked to free. TCP must therefore be
                #    LISTENING; UDP rows carry no state column, so they pass.
                if len(parts) < 4:
                    continue
                proto, local = parts[0].upper(), parts[1]
                if not local.endswith(f':{port}'):
                    continue
                if proto == 'TCP' and 'LISTENING' not in parts:
                    continue
                pid = parts[-1]
                if not pid.isdigit() or pid == '0':
                    continue
                # Get process name
                try:
                    name_output = subprocess.check_output(
                        f'tasklist /FI "PID eq {pid}" /FO CSV /NH',
                        shell=True,
                        stderr=subprocess.STDOUT,
                        text=True
                    ).strip()
                    proc_name = name_output.split(',')[0].strip('"') if name_output else "unknown"
                except Exception:
                    proc_name = "unknown"
                processes.append((pid, f"{proc_name} (PID: {pid})"))
        except subprocess.CalledProcessError:
            pass
    else:
        try:
            output = subprocess.check_output(
                f'lsof -i :{port}',
                shell=True,
                stderr=subprocess.STDOUT,
                text=True
            )

            for line in output.strip().split('\n')[1:]:  # Skip header
                parts = line.split()
                if len(parts) > 1:
                    pid = parts[1]
                    proc_name = parts[0] if parts else "unknown"
                    if pid.isdigit():
                        processes.append((pid, f"{proc_name} (PID: {pid})"))
        except subprocess.CalledProcessError:
            pass

    # Deduplicate by PID
    seen = set()
    unique = []
    for pid, details in processes:
        if pid not in seen:
            seen.add(pid)
            unique.append((pid, details))
    return unique


def kill_process_on_port(port, force=False):
    """Kill all processes running on the specified port."""

    processes = find_processes_on_port(port)

    if not processes:
        print(f"[OK] No processes found on port {port}")
        return True

    # Show what will be killed
    print(f"Found {len(processes)} process(es) on port {port}:")
    for pid, details in processes:
        print(f"  - {details}")

    # Confirm unless --force
    if not force:
        try:
            response = input("\nKill these processes? [y/N]: ").strip().lower()
            if response not in ('y', 'yes'):
                print("Aborted.")
                return False
        except (EOFError, KeyboardInterrupt):
            print("\nAborted.")
            return False

    # Kill processes
    success = True
    for pid, details in processes:
        try:
            if sys.platform == "win32":
                subprocess.run(
                    f'taskkill /PID {pid} /F',
                    shell=True,
                    check=True,
                    capture_output=True
                )
            else:
                sig = signal.SIGKILL if force else signal.SIGTERM
                os.kill(int(pid), sig)
            print(f"[OK] Killed {details}")
        except ProcessLookupError:
            print(f"[OK] Process {pid} no longer exists")
        except subprocess.CalledProcessError as e:
            print(f"[FAIL] Failed to kill {details}: {e}")
            success = False
        except Exception as e:
            print(f"[FAIL] Failed to kill {details}: {e}")
            success = False

    return success


def main():
    parser = argparse.ArgumentParser(
        description='Kill processes running on a specific port',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  python kill-ports.py              # Kill processes on port 3001 (with confirmation)
  python kill-ports.py --force      # Kill without confirmation
  python kill-ports.py --port 8080  # Kill processes on port 8080
  python kill-ports.py -f -p 8080   # Kill on port 8080 without confirmation
        """
    )

    parser.add_argument(
        '-p', '--port',
        type=int,
        default=3001,
        help='Port number to kill processes on (default: 3001)'
    )

    parser.add_argument(
        '-f', '--force',
        action='store_true',
        help='Kill without confirmation (also uses SIGKILL on Unix)'
    )

    args = parser.parse_args()

    if args.port < 1 or args.port > 65535:
        print(f"[FAIL] Error: Port must be between 1 and 65535")
        sys.exit(1)

    print(f"Checking port {args.port}...")
    success = kill_process_on_port(args.port, force=args.force)

    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
