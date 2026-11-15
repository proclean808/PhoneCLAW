# PhoneCLAW: Dual-phone recovery supervisor

Deploy independently to S25 and S26. This is an opt-in, non-root Termux watchdog for **known runit services**; it does not claim Android Accessibility or screen capture permissions.

## Prerequisites
Install Termux, Termux:Boot (same signing source), and `termux-services`. Open Termux:Boot once. In Android settings, permit background operation and exempt Termux/Termux:Boot from battery optimization where supported.

## Setup on EACH phone
```sh
pkg install termux-services bash coreutils util-linux
mkdir -p ~/.termux/boot ~/.phoneclaw-recovery
# Copy scripts/recovery-watchdog.sh into ~/recovery-watchdog.sh and chmod +x
cat > ~/.termux/boot/20-phoneclaw-recovery <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
export RECOVERY_SERVICES="itzu-memory:8765"
while :; do
  "$HOME/recovery-watchdog.sh"
  sleep 60
done
EOF
chmod +x ~/.termux/boot/20-phoneclaw-recovery
```

Only list services already configured in runit. For each service, ensure its `$PREFIX/var/service/<name>/run` starts the correct process and enable it with `sv-enable <name>`. Never list a service that is not installed. Configure ports independently on each phone. The example is illustrative; do not assume the memory server is supervised.

## DroidVNC-NG
Enable Settings → Start on Boot, check Permissions Dashboard, enable Accessibility input if desired, and set a unique password. Android may require user approval for screen capture; do not attempt to bypass it. Use the app's built-in restart handling. The Termux watchdog must not repeatedly force-start DroidVNC-NG.

## Verification
1. Run the watchdog manually with a configured service and check `~/.phoneclaw-recovery/recovery.log`.
2. Stop one supervised service and verify recovery after the cooldown.
3. Reboot each phone separately and check local health and the browser viewer.
4. Verify actual remote input, not merely screen streaming.
5. Do not claim parity until both phones pass independent tests.

Security: do not expose raw VNC ports publicly. Prefer private VPN or authenticated tunnel. Never auto-restart an application when permission is denied; surface an operator action.
