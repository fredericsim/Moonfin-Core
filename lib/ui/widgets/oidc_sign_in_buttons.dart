import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:server_core/server_core.dart';

import '../../auth/models/server.dart';
import '../../auth/services/oidc_browser_navigation.dart';
import '../../auth/services/oidc_provider_service.dart';
import '../../auth/services/oidc_pwa_handoff_service.dart';
import '../../l10n/app_localizations.dart';
import '../../util/platform_detection.dart';

typedef OidcProviderLoader = Future<List<OidcProvider>> Function(
  String baseUrl,
);
typedef OidcNavigator = bool Function(Uri uri);

/// Discovers same-origin web sign-in choices. Installed iOS PWAs use a server
/// handoff so system Safari can reuse its Google login; other web clients use
/// the existing current-tab credential import.
class OidcSignInButtons extends StatefulWidget {
  final Server server;
  final OidcProviderLoader? loadProviders;
  final OidcNavigator? navigate;
  final String? pageOrigin;
  final bool? webEnabled;
  final bool? handoffEnabled;
  final OidcPwaHandoffService? handoffService;
  final OidcNavigator? openBrowser;

  /// True after processing the credentials; false while another sign-in owns
  /// the screen, so the approved result is retained and delivered again later.
  /// A handled rejection calls the handoff service's rejectCompletion before
  /// returning true, so the unused session is revoked after the lease ends.
  final Future<bool> Function(Map<String, dynamic>)? onAuthenticated;

  const OidcSignInButtons({
    super.key,
    required this.server,
    this.loadProviders,
    this.navigate,
    this.pageOrigin,
    this.webEnabled,
    this.handoffEnabled,
    this.handoffService,
    this.openBrowser,
    this.onAuthenticated,
  });

  @override
  State<OidcSignInButtons> createState() => _OidcSignInButtonsState();
}

class _OidcSignInButtonsState extends State<OidcSignInButtons>
    with WidgetsBindingObserver {
  late final OidcPwaHandoffService _handoff =
      widget.handoffService ?? OidcPwaHandoffService();
  final Map<String, OidcPwaHandoff> _prepared = {};
  OidcPwaHandoff? _active;
  Timer? _pollTimer;
  Timer? _refreshTimer;
  OidcPwaHandoff? _pollingAttempt;
  bool _failed = false;
  bool get _useHandoff =>
      (widget.handoffEnabled ?? oidcNeedsBrowserHandoff()) &&
      widget.onAuthenticated != null &&
      Uri.parse(widget.server.address).scheme == 'https';
  bool _needsHandoff(OidcProvider provider) =>
      _useHandoff && provider.supportsPwaHandoff;

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    _refreshTimer?.cancel();
    for (final prepared in _prepared.values) {
      unawaited(_handoff.cancel(prepared));
    }
    // Keep the active request for a cold PWA relaunch. It expires server-side.
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_poll());
    } else {
      _pollTimer?.cancel();
    }
  }

  Future<void> _poll() async {
    final attempt = _active;
    if (attempt == null || identical(_pollingAttempt, attempt) || !mounted) {
      return;
    }
    if (_handoff.isRetired(attempt)) {
      _clearCompletedAttempt(attempt);
      return;
    }
    if (attempt.expired) {
      _endAttempt(failed: true);
      return;
    }
    _pollingAttempt = attempt;
    try {
      final auth = await _handoff.poll(attempt);
      if (!mounted || _active != attempt) {
        // Disposal retains the request for another screen. Only an explicit
        // cancellation/replacement makes this result stale and revocable.
        if (_active != attempt && auth != null) {
          unawaited(_handoff.discardAuthentication(attempt, auth));
        }
        return;
      }
      if (auth != null) {
        var processed = false;
        try {
          // Schedule the UI update before the callback acquires its lease.
          // The service also guards stale cancel handlers and other screens.
          setState(() {});
          processed = await _handoff.processCompletion(
            attempt,
            () => widget.onAuthenticated!(auth),
          );
        } catch (_) {
          if (mounted) setState(() => _failed = true);
        } finally {
          if (mounted) setState(() {});
        }
        if (processed || _handoff.isRetired(attempt)) {
          _clearCompletedAttempt(attempt);
          return;
        }
        // A busy or interrupted screen has not consumed these credentials.
        // Retry delivery from the retained result without another browser flow.
      }
    } on DioException catch (e) {
      if (mounted &&
          _active == attempt &&
          const [
            400,
            401,
            403,
            404,
            409,
            410,
          ].contains(e.response?.statusCode)) {
        _endAttempt(failed: true);
        return;
      }
    } catch (_) {
      if (mounted && _active == attempt) {
        _endAttempt(failed: true);
        return;
      }
    } finally {
      // A cancelled request may finish after its replacement has started.
      // Only the request that owns this guard may release it.
      if (identical(_pollingAttempt, attempt)) {
        _pollingAttempt = null;
      }
    }
    _schedulePoll(attempt);
  }

  void _schedulePoll(OidcPwaHandoff attempt) {
    if (mounted &&
        _active == attempt &&
        (WidgetsBinding.instance.lifecycleState == null ||
            WidgetsBinding.instance.lifecycleState ==
                AppLifecycleState.resumed)) {
      _pollTimer?.cancel();
      _pollTimer = Timer(const Duration(seconds: 2), () => unawaited(_poll()));
    }
  }

  void _clearCompletedAttempt(OidcPwaHandoff attempt) {
    if (!mounted || _active != attempt) return;
    _active = null;
    _pollTimer?.cancel();
    setState(() {
      _openingProvider = null;
      _failed = false;
    });
    unawaited(_load());
  }

  void _endAttempt({bool failed = false}) {
    final attempt = _active;
    if (attempt != null && _handoff.isCompleting(attempt)) {
      _schedulePoll(attempt);
      return;
    }
    _active = null;
    _pollTimer?.cancel();
    if (attempt != null) unawaited(_handoff.cancel(attempt));
    setState(() {
      _openingProvider = null;
      _failed = failed;
    });
    unawaited(_load());
  }

  List<OidcProvider> _providers = const [];
  String? _openingProvider;
  int _loadGeneration = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_load());
  }

  @override
  void didUpdateWidget(OidcSignInButtons oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.server.address != widget.server.address ||
        oldWidget.server.serverType != widget.server.serverType ||
        oldWidget.pageOrigin != widget.pageOrigin ||
        oldWidget.webEnabled != widget.webEnabled ||
        oldWidget.handoffEnabled != widget.handoffEnabled) {
      if (_active != null && _handoff.isCompleting(_active!)) {
        _active = null;
        _openingProvider = null;
        _pollTimer?.cancel();
        unawaited(_load());
      } else if (_active != null) {
        _endAttempt();
      } else {
        unawaited(_load());
      }
    }
  }

  Future<void> _load() async {
    final generation = ++_loadGeneration;
    _refreshTimer?.cancel();
    final stale = _prepared.values.toList();
    _prepared.clear();
    for (final attempt in stale) {
      unawaited(_handoff.cancel(attempt));
    }
    if (!_eligible) {
      if (mounted) setState(() => _providers = const []);
      return;
    }

    try {
      final loader =
          widget.loadProviders ?? OidcProviderService().fetchProviders;
      final providers = await loader(widget.server.address);
      if (!mounted || generation != _loadGeneration) return;
      setState(() => _providers = providers);
      if (_useHandoff && _active == null) {
        await _handoff.resumePendingHandoff();
        if (!mounted || generation != _loadGeneration) return;
        final restored = _handoff.restore(widget.server.address, providers);
        if (restored != null) {
          setState(() {
            _active = restored;
            _openingProvider = restored.providerId;
          });
          unawaited(_poll());
          return;
        }
        for (final provider in providers.where(_needsHandoff)) {
          final prepared = await _handoff.prepare(
            widget.server.address,
            provider,
          );
          if (!mounted || generation != _loadGeneration) {
            unawaited(_handoff.cancel(prepared));
            return;
          }
          setState(() => _prepared[provider.id] = prepared);
        }
        _refreshTimer?.cancel();
        _refreshTimer = Timer(const Duration(minutes: 4), () {
          if (_active == null) unawaited(_load());
        });
      }
    } catch (_) {
      // OIDC is an optional server capability. Leave the normal password and
      // Quick Connect UI untouched when discovery is unavailable.
      if (mounted && generation == _loadGeneration) {
        setState(() => _failed = true);
      }
    }
  }

  bool get _eligible {
    if (!(widget.webEnabled ?? PlatformDetection.isWeb) ||
        widget.server.serverType != ServerType.jellyfin) {
      return false;
    }
    return canUseOidcWebFlow(
      serverBaseUrl: widget.server.address,
      pageOrigin: widget.pageOrigin ?? oidcBrowserPageOrigin(),
    );
  }

  void _open(OidcProvider provider) {
    if (_openingProvider != null) return;
    setState(() {
      _openingProvider = provider.id;
      _failed = false;
    });
    if (_needsHandoff(provider)) {
      final attempt = _prepared.remove(provider.id);
      if (attempt == null || attempt.expired) {
        setState(() => _openingProvider = null);
        unawaited(_load());
        return;
      }
      _active = attempt;
      try {
        _handoff.remember(attempt);
        if (!(widget.openBrowser ?? openOidcInSystemBrowser)(
          attempt.browserUri,
        )) {
          _endAttempt(failed: true);
          return;
        }
        unawaited(_poll());
      } catch (_) {
        _endAttempt(failed: true);
      }
      return;
    }
    final opened = (widget.navigate ?? openOidcInCurrentTab)(provider.startUri);
    if (opened || !mounted) return;
    setState(() => _openingProvider = null);
  }

  @override
  Widget build(BuildContext context) {
    if (_providers.isEmpty) return const SizedBox.shrink();
    final l10n = AppLocalizations.of(context);

    return Padding(
      padding: const EdgeInsets.only(bottom: 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          for (var index = 0; index < _providers.length; index++) ...[
            if (index > 0) const SizedBox(height: 10),
            OutlinedButton.icon(
              key: ValueKey('oidc-${_providers[index].id}'),
              onPressed:
                  _openingProvider == null &&
                      (!_needsHandoff(_providers[index]) ||
                          _prepared.containsKey(_providers[index].id))
                  ? () => _open(_providers[index])
                  : null,
              icon: _openingProvider == _providers[index].id
                  ? const SizedBox.square(
                      dimension: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.login_rounded),
              label: Text(
                '${l10n.signIn} · ${_providers[index].effectiveDisplayName}',
              ),
              style: OutlinedButton.styleFrom(minimumSize: const Size(220, 48)),
            ),
          ],
          if (_active != null) ...[
            Text(
              _handoff.isCompleting(_active!)
                  ? l10n.signingIn
                  : l10n.absOpenIdWaiting,
              textAlign: TextAlign.center,
            ),
            TextButton(
              onPressed: _handoff.isCompleting(_active!)
                  ? null
                  : () => _endAttempt(),
              child: Text(l10n.cancel),
            ),
          ],
          if (_failed) ...[
            Text(l10n.loginFailed, textAlign: TextAlign.center),
            TextButton(
              onPressed: () {
                setState(() => _failed = false);
                unawaited(_load());
              },
              child: Text(l10n.retry),
            ),
          ],
        ],
      ),
    );
  }
}
