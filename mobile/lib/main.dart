import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:sentry_flutter/sentry_flutter.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:provider/provider.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_stripe/flutter_stripe.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'core/env.dart';
import 'core/services/audio_player_service.dart';
import 'core/services/radio_presence_service.dart';
import 'core/services/app_presence.dart';
import 'core/services/radio_background_sync_service.dart';
import 'core/services/radio_connection_monitor.dart';
import 'core/app_messenger.dart';
import 'core/auth/auth_service.dart';
import 'core/services/push_notification_service.dart';
import 'core/services/app_update_service.dart';
import 'core/services/payments_service.dart';
import 'core/services/pending_purchase_queue.dart';
import 'core/navigation/app_link_listener.dart';
import 'core/navigation/notification_destination.dart';
import 'core/navigation/app_router.dart';
import 'core/navigation/app_routes.dart';
import 'core/theme/dimension_tokens.dart';
import 'core/theme/networx_theme.dart';
import 'core/theme/theme_controller.dart';
import 'widgets/keyboard_dismiss.dart';
import 'widgets/login_screen.dart';
import 'widgets/home_screen.dart';
import 'widgets/splash_loading_screen.dart';
import 'features/welcome/welcome_landing_screen.dart';
import 'features/auth/phone_mfa_gate.dart';
import 'firebase_options.dart';

Future<void> _startApp() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Draw behind the status and navigation bars on Android, the same way
  // iPhone already lays the reel under the clock and home indicator.
  if (!kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.iOS)) {
    await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  }
  FlutterError.onError = (details) {
    FlutterError.presentError(details);
    if (kReleaseMode) {
      debugPrint(details.exceptionAsString());
    }
  };
  PlatformDispatcher.instance.onError = (error, stack) {
    debugPrint('Uncaught error: $error');
    return true;
  };

  try {
    await dotenv.load(fileName: '.env');
  } catch (e) {
    debugPrint('Warning: Could not load .env file: $e');
  }

  // Theme mode persistence (System/Dark/Light). Default = Dark.
  final themeController = ThemeController();
  await themeController.load();

  // Stands up the audio_service handler (music + DJ voice-over players) and
  // configures the audio session for background playback.
  await AudioPlayerService.ensureInitialized();

  // Initialize Stripe
  final stripePublishableKey = env('STRIPE_PUBLISHABLE_KEY');
  if (stripePublishableKey != null && stripePublishableKey.isNotEmpty) {
    Stripe.publishableKey = stripePublishableKey;
    debugPrint('Stripe initialized successfully');
  } else {
    debugPrint('Warning: STRIPE_PUBLISHABLE_KEY not found in .env');
  }

  // Initialize Supabase BEFORE radio sync so DJ booth realtime (`mic_on`)
  // can subscribe on cold start instead of permanently skipping.
  final supabaseUrl = env('SUPABASE_URL');
  final supabaseAnonKey = env('SUPABASE_ANON_KEY');
  if (supabaseUrl != null &&
      supabaseAnonKey != null &&
      supabaseUrl.isNotEmpty &&
      supabaseAnonKey.isNotEmpty) {
    try {
      await Supabase.initialize(url: supabaseUrl, anonKey: supabaseAnonKey);
      debugPrint('Supabase initialized successfully');
    } catch (e) {
      // Already initialized or unavailable in this environment.
      debugPrint('Supabase init skipped: $e');
    }
  } else {
    debugPrint('Warning: SUPABASE_URL / SUPABASE_ANON_KEY missing in .env');
  }

  // Must start before the sync service so the first poll already knows whether
  // the link is healthy.
  RadioConnectionMonitor.instance.start();
  RadioPresenceService.instance.start();
  RadioBackgroundSyncService.instance.start();

  // Initialize Firebase with timeout so app doesn't hang on emulator/slow network
  bool firebaseInitialized = false;
  try {
    await Firebase.initializeApp(
      options: DefaultFirebaseOptions.currentPlatform,
    ).timeout(
      const Duration(seconds: 12),
      onTimeout: () {
        debugPrint(
          'Firebase init timed out (e.g. emulator) – showing login anyway',
        );
        throw TimeoutException('Firebase initialization timed out');
      },
    );
    firebaseInitialized = true;
    debugPrint('Firebase initialized successfully');

    // Must be registered before runApp for background/terminated iOS delivery.
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

    try {
      await AuthService.warmUpGoogleSignIn();
      debugPrint('Google Sign-In initialized successfully');
    } catch (e) {
      debugPrint('Google Sign-In init failed (will retry on sign-in): $e');
    }

    // Don't block the first frame on the APNs token. Registration retries
    // after login, when a real auth token exists.
    unawaited(PushNotificationService().initialize());
  } catch (e) {
    debugPrint('Error initializing Firebase: $e');
    debugPrint('App will continue but authentication features will not work');
  }

  final dsn = env('SENTRY_DSN');
  if (dsn != null && dsn.isNotEmpty) {
    await SentryFlutter.init((options) {
      options.dsn = dsn;
      options.tracesSampleRate = 0.1;
    });
  }

  final navigatorKey = GlobalKey<NavigatorState>();
  runApp(MyApp(
    firebaseInitialized: firebaseInitialized,
    themeController: themeController,
    navigatorKey: navigatorKey,
  ));
}

void main() {
  runZonedGuarded(() async {
    await _startApp();
  }, (error, stack) {
    debugPrint('Zone error: $error');
  });
}

class MyApp extends StatefulWidget {
  final bool firebaseInitialized;
  final ThemeController themeController;
  final GlobalKey<NavigatorState> navigatorKey;

  const MyApp({
    super.key,
    this.firebaseInitialized = false,
    required this.themeController,
    required this.navigatorKey,
  });

  @override
  State<MyApp> createState() => _MyAppState();
}

class _MyAppState extends State<MyApp> {
  final PresenceNavigatorObserver _presenceObserver = PresenceNavigatorObserver();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final navContext = widget.navigatorKey.currentContext;
      if (navContext != null) {
        unawaited(AppUpdateService.instance.checkAndPrompt(navContext));
      }

      unawaited(AppLinkListener.attach(widget.navigatorKey));

      if (!widget.firebaseInitialized) return;
      PushNotificationService().onNotificationTap = (data) {
        final nav = widget.navigatorKey.currentState;
        if (nav == null) return;
        final type = data['type']?.toString();
        if (type == 'song_played' && data['playId'] != null) {
          nav.pushNamed(
            AppRoutes.analytics,
            arguments: {'playId': data['playId']},
          );
        } else if (type == 'up_next' ||
            type == 'live_now' ||
            type == 'song_up_next' ||
            type == 'song_up_next_5min' ||
            type == 'song_live_now' ||
            type == 'artist_song_on_radio' ||
            type == 'artist_song_first_play' ||
            type == 'followed_artist_up_next' ||
            type == 'followed_artist_up_next_5min') {
          nav.pushNamed(AppRoutes.player);
        } else if (type == 'artist_live_now' && data['artistId'] != null) {
          nav.pushNamed(
            AppRoutes.watchLive,
            arguments: data['artistId'].toString(),
          );
        } else if (type == 'new_message' && data['senderId'] != null) {
          nav.pushNamed(
            AppRoutes.thread,
            arguments: {
              'myUserId': '',
              'otherUserId': data['senderId'].toString(),
              'otherDisplayName': null,
            },
          );
        } else if (type == 'message_request') {
          nav.pushNamed(
            AppRoutes.messages,
            arguments: {'tab': 'requests'},
          );
        } else if (type == 'new_message') {
          nav.pushNamed(AppRoutes.messages);
        } else if (type == 'feed_post_liked') {
          unawaited(openNotificationTarget(nav, data));
        } else if (type == 'song_liked' ||
            type == 'followed_artist_new_upload') {
          nav.pushNamed(AppRoutes.notifications);
        } else if (type == 'new_follower' && data['followerId'] != null) {
          nav.pushNamed(
            AppRoutes.artistProfile,
            arguments: data['followerId'].toString(),
          );
        } else if (type == 'user_signup') {
          nav.pushNamed(AppRoutes.adminDashboard);
        } else if (type == 'app_update') {
          unawaited(
            AppUpdateService.openStoreUrl(data['storeUrl']?.toString()),
          );
        }
      };
    });
  }

  @override
  Widget build(BuildContext context) {
    return MultiProvider(
      providers: [
        ChangeNotifierProvider<AuthService>(
          create: (_) => AuthService(firebaseInitialized: widget.firebaseInitialized),
        ),
        ChangeNotifierProvider<ThemeController>.value(value: widget.themeController),
      ],
      child: Consumer<ThemeController>(
        builder: (context, theme, child) {
          // Brand primary will become role-aware once the navigation shell
          // consolidates the user profile. Default to Artist amethyst for now.
          const brand = NetworxBrand.artist;
          return MaterialApp(
            navigatorKey: widget.navigatorKey,
            scaffoldMessengerKey: appMessengerKey,
            title: 'NETWORX',
            theme: buildNetworxTheme(brightness: Brightness.light, brand: brand),
            darkTheme:
                buildNetworxTheme(brightness: Brightness.dark, brand: brand),
            themeMode: theme.themeMode,
            builder: (context, child) {
              // DimensionTokens static getters follow the resolved Material
              // brightness (system/light/dark) so Dimension chrome matches web.
              DimensionTokens.bindBrightness(Theme.of(context).brightness);
              return KeyboardDismiss(child: child ?? const SizedBox.shrink());
            },
            navigatorObservers: [_presenceObserver],
            initialRoute: AppRoutes.root,
            routes: {
              AppRoutes.root: (context) => const AuthWrapper(),
              AppRoutes.welcome: (context) => const WelcomeLandingScreen(),
              AppRoutes.login: (context) => const LoginScreen(),
              AppRoutes.home: (context) => const PhoneMfaGate(child: _SignedInHome()),
            },
            onGenerateRoute: AppRouter.onGenerateRoute,
          );
        },
      ),
    );
  }
}

class _SignedInHome extends StatefulWidget {
  const _SignedInHome();

  @override
  State<_SignedInHome> createState() => _SignedInHomeState();
}

class _SignedInHomeState extends State<_SignedInHome> {
  @override
  void initState() {
    super.initState();
    // Redeem any store purchase whose backend call never landed.
    unawaited(PendingPurchaseQueue.instance.drain(PaymentsService()));
  }

  @override
  Widget build(BuildContext context) => const HomeScreen();
}

class AuthWrapper extends StatelessWidget {
  const AuthWrapper({super.key});

  @override
  Widget build(BuildContext context) {
    return Consumer<AuthService>(
      builder: (context, authService, child) {
        // Check if Firebase is initialized
        if (!authService.firebaseInitialized) {
          debugPrint('AuthWrapper: Firebase not initialized');
          return const WelcomeLandingScreen();
        }

        return StreamBuilder(
          stream: authService.authStateChanges,
          builder: (context, snapshot) {
            if (kDebugMode) {
              debugPrint(
                'AuthWrapper: connectionState=${snapshot.connectionState}, hasData=${snapshot.hasData}',
              );
            }

            // Show branded loading screen while checking auth state
            if (snapshot.connectionState == ConnectionState.waiting) {
              return const SplashLoadingScreen();
            }

            // Handle errors
            if (snapshot.hasError) {
              return Scaffold(
                body: Center(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      const Icon(
                        Icons.error_outline,
                        size: 48,
                        color: Colors.red,
                      ),
                      const SizedBox(height: 16),
                      const Text(
                        'We could not finish signing you in. Try again.',
                      ),
                      const SizedBox(height: 16),
                      ElevatedButton(
                        onPressed: () => Navigator.of(
                          context,
                        ).pushReplacementNamed(AppRoutes.login),
                        child: const Text('Go to Login'),
                      ),
                    ],
                  ),
                ),
              );
            }

            // User is authenticated - show home with navigation
            if (snapshot.hasData && snapshot.data != null) {
              if (authService.isGuest) {
                unawaited(authService.clearGuest());
              }
              AppPresence.instance.start();
              return const PhoneMfaGate(child: _SignedInHome());
            }
            AppPresence.instance.stop();

            if (!authService.guestReady) {
              return const SplashLoadingScreen();
            }

            // Continue as guest keeps the same home shell without an account.
            if (authService.isGuest) {
              return const HomeScreen();
            }

            // User is not authenticated - show the public landing page first.
            // Sign up / Log in CTAs push the LoginScreen on top.
            return const WelcomeLandingScreen();
          },
        );
      },
    );
  }
}
