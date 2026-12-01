import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:provider/provider.dart';

import '../../core/auth/auth_service.dart';
import '../../core/navigation/app_routes.dart';
import '../../core/services/api_service.dart';
import '../../core/services/invite_service.dart';
import '../../core/services/nearby_service.dart';
import '../../core/services/users_service.dart';

enum FindPeopleIntent { profile, message }

class FoundPerson {
  const FoundPerson({
    required this.id,
    this.displayName,
    this.username,
    this.avatarUrl,
    this.headline,
    this.role,
  });

  final String id;
  final String? displayName;
  final String? username;
  final String? avatarUrl;
  final String? headline;
  final String? role;

  factory FoundPerson.fromJson(Map<String, dynamic> json) {
    return FoundPerson(
      id: (json['id'] ?? '').toString(),
      displayName: (json['displayName'] ?? json['display_name'])?.toString(),
      username: json['username']?.toString(),
      avatarUrl: (json['avatarUrl'] ?? json['avatar_url'])?.toString(),
      headline: json['headline']?.toString(),
      role: json['role']?.toString(),
    );
  }
}

void openPersonProfile(BuildContext context, String userId) {
  Navigator.pushNamed(context, AppRoutes.artistProfile, arguments: userId);
}

class FindPeopleSheet extends StatefulWidget {
  const FindPeopleSheet({super.key, this.intent = FindPeopleIntent.profile});

  final FindPeopleIntent intent;

  static Future<void> show(
    BuildContext context, {
    FindPeopleIntent intent = FindPeopleIntent.profile,
  }) {
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => FractionallySizedBox(
        heightFactor: 0.92,
        child: FindPeopleSheet(intent: intent),
      ),
    );
  }

  @override
  State<FindPeopleSheet> createState() => _FindPeopleSheetState();
}

class _FindPeopleSheetState extends State<FindPeopleSheet> {
  final TextEditingController _query = TextEditingController();
  final NearbyService _nearby = NearbyService();
  final UsersService _users = UsersService();
  final ApiService _api = ApiService();

  bool _friendsOnly = false;
  bool _loading = false;
  bool _contactsEnabled = false;
  List<FoundPerson> _people = const [];
  List<FoundPerson> _friends = const [];
  List<FoundPerson> _contactMatches = const [];
  List<Contact> _unmatched = const [];

  @override
  void initState() {
    super.initState();
    _loadFriends();
    _loadDiscoverySetting();
  }

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _loadDiscoverySetting() async {
    try {
      final res = await _api.get('users/me/contact-discovery');
      if (!mounted || res is! Map) return;
      setState(() => _contactsEnabled = res['enabled'] == true);
    } catch (_) {}
  }

  Future<void> _loadFriends() async {
    try {
      final me = await Provider.of<AuthService>(context, listen: false).getUserProfile();
      if (me == null) return;
      final friends = await _users.getFriends(me.id);
      if (!mounted) return;
      setState(() {
        _friends = friends
            .map(
              (friend) => FoundPerson(
                id: friend.id,
                displayName: friend.displayName,
                username: friend.username,
                avatarUrl: friend.avatarUrl,
                headline: friend.headline,
                role: friend.role,
              ),
            )
            .toList();
      });
    } catch (_) {}
  }

  Future<void> _search(String value) async {
    final q = value.trim();
    if (_friendsOnly || q.length < 2) {
      setState(() => _people = const []);
      return;
    }
    setState(() => _loading = true);
    try {
      final res = await _nearby.listPeople(
        search: q,
        role: 'all',
        includeListeners: true,
        limit: 20,
      );
      final raw = (res['items'] as List?) ?? const [];
      if (!mounted) return;
      setState(() {
        _people = raw
            .whereType<Map>()
            .map((e) => FoundPerson.fromJson(e.map((k, v) => MapEntry(k.toString(), v))))
            .toList();
      });
    } catch (_) {
      if (mounted) setState(() => _people = const []);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _setDiscovery(bool enabled) async {
    try {
      await _api.put('users/me/contact-discovery', {'enabled': enabled});
      if (mounted) setState(() => _contactsEnabled = enabled);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e')),
      );
    }
  }

  Future<void> _importContacts() async {
    final granted = await FlutterContacts.requestPermission(readonly: true);
    if (!granted) return;
    final contacts = await FlutterContacts.getContacts(withProperties: true);
    final phones = <String>[];
    for (final contact in contacts) {
      for (final phone in contact.phones) {
        if (phone.number.trim().isNotEmpty) phones.add(phone.number);
      }
    }
    final res = await _api.post('users/contacts/match', {'phones': phones});
    final matched = res is Map ? (res['matches'] as List?) ?? const [] : const [];
    final people = matched.whereType<Map>().map((e) {
      return FoundPerson.fromJson(e.map((k, v) => MapEntry(k.toString(), v)));
    }).toList();
    // The server never returns the phone, so unmatched is everyone we could not
    // pair. Showing the local contact name is enough for an invite.
    final names = people
        .map((person) => (person.displayName ?? '').toLowerCase())
        .where((name) => name.isNotEmpty)
        .toSet();
    if (!mounted) return;
    setState(() {
      _contactMatches = people;
      _unmatched = contacts
          .where((contact) =>
              contact.phones.isNotEmpty &&
              !names.contains(contact.displayName.toLowerCase()))
          .take(40)
          .toList();
    });
  }

  Future<void> _open(FoundPerson person) async {
    if (widget.intent == FindPeopleIntent.message) {
      final me = await Provider.of<AuthService>(context, listen: false).getUserProfile();
      if (!mounted) return;
      final navigator = Navigator.of(context);
      navigator.pop();
      navigator.pushNamed(
        AppRoutes.thread,
        arguments: {
          'myUserId': me?.id ?? '',
          'otherUserId': person.id,
          'otherDisplayName': person.displayName,
        },
      );
      return;
    }
    Navigator.pop(context);
    openPersonProfile(context, person.id);
  }

  @override
  Widget build(BuildContext context) {
    final term = _query.text.trim().toLowerCase();
    final friends = _friends.where((person) {
      if (term.isEmpty) return true;
      return '${person.displayName ?? ''} ${person.username ?? ''}'.toLowerCase().contains(term);
    }).toList();
    final shown = _friendsOnly ? friends : _people;

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        children: [
          Text(
            widget.intent == FindPeopleIntent.message ? 'New message' : 'Find people',
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _query,
            decoration: const InputDecoration(
              hintText: 'Search by name or username',
              prefixIcon: Icon(Icons.search),
            ),
            onChanged: (value) {
              setState(() {});
              _search(value);
            },
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            children: [
              FilterChip(
                label: const Text('Friends'),
                selected: _friendsOnly,
                onSelected: (value) => setState(() => _friendsOnly = value),
              ),
            ],
          ),
          if (_loading) const LinearProgressIndicator(),
          ...shown.map(_tile),
          const Divider(height: 32),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Let friends find me from contacts'),
            subtitle: const Text('Uses your verified phone. The address book is not saved.'),
            value: _contactsEnabled,
            onChanged: _setDiscovery,
          ),
          FilledButton.tonalIcon(
            onPressed: _importContacts,
            icon: const Icon(Icons.contacts_outlined),
            label: const Text('Import contacts'),
          ),
          ..._contactMatches.map(_tile),
          if (_unmatched.isNotEmpty) ...[
            const SizedBox(height: 12),
            Text('Invite', style: Theme.of(context).textTheme.titleMedium),
            ..._unmatched.map((contact) {
              final phone = contact.phones.isEmpty ? null : contact.phones.first.number;
              return ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(contact.displayName),
                subtitle: const Text('Not on Networx yet'),
                trailing: TextButton(
                  onPressed: phone == null
                      ? null
                      : () => InviteService.shareViaText(phone: phone),
                  child: const Text('Invite'),
                ),
              );
            }),
          ],
        ],
      ),
    );
  }

  Widget _tile(FoundPerson person) {
    final name = person.displayName?.trim().isNotEmpty == true
        ? person.displayName!
        : (person.username ?? 'Listener');
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: CircleAvatar(
        backgroundImage: (person.avatarUrl ?? '').isNotEmpty
            ? CachedNetworkImageProvider(person.avatarUrl!)
            : null,
        child: (person.avatarUrl ?? '').isEmpty ? const Icon(Icons.person) : null,
      ),
      title: Text(name),
      subtitle: person.username == null ? null : Text('@${person.username}'),
      onTap: () => _open(person),
    );
  }
}
