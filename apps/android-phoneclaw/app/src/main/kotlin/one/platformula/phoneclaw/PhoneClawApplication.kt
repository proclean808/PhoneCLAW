package one.platformula.phoneclaw

import android.app.Application

/**
 * D0 application entry point.
 *
 * Deliberately does nothing on start: no network stack, no Termux bridge, no
 * provider client, no background work. Anything initialized here would run
 * before the user has seen a single screen, which is exactly where an
 * unintended capability would hide.
 */
class PhoneClawApplication : Application()
