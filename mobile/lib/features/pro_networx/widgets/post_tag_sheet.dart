import 'dart:async';

import 'package:flutter/material.dart';

import '../../../core/models/pro_networx_models.dart';
import '../../../core/services/pro_networx_service.dart';

/// Search people to tag on a post. Returns the chosen users.
class PostTagSheet extends StatefulWidget {
  const PostTagSheet({super.key, required this.initial});

  final List<TaggableUser> initial;

  static Future<List<TaggableUser>?> show(
    BuildContext context, {
    required List<TaggableUser> initial,
  }) {
    return showModalBottomSheet<List<TaggableUser>>(
      context: context,
      isScrollControlled: true,
      builder: (_) => PostTagSheet(initial: initial),
    );
  }

  @override
  State<PostTagSheet> createState() => _PostTagSheetState();
}

class _PostTagSheetState extends State<PostTagSheet> {
  final ProNetworxService _service = ProNetworxService();
  final TextEditingController _query = TextEditingController();
  final List<TaggableUser> _selected = [];
  List<TaggableUser> _results = const [];
  Timer? _debounce;
  bool _searching = false;

  @override
  void initState() {
    super.initState();
    _selected.addAll(widget.initial);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  void _onChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 250), () => _search(value));
  }

  Future<void> _search(String value) async {
    final query = value.trim();
    if (query.isEmpty) {
      if (mounted) setState(() => _results = const []);
      return;
    }
    setState(() => _searching = true);
    try {
      final items = await _service.searchTaggableUsers(query);
      if (!mounted) return;
      setState(() => _results = items);
    } catch (_) {
      if (mounted) setState(() => _results = const []);
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  void _toggle(TaggableUser user) {
    setState(() {
      final index = _selected.indexWhere((item) => item.userId == user.userId);
      if (index >= 0) {
        _selected.removeAt(index);
      } else if (_selected.length < 10) {
        _selected.add(user);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 12, 16, 16 + bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Text(
                  'Tag people',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                ),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context, List<TaggableUser>.from(_selected)),
                child: const Text('Done'),
              ),
            ],
          ),
          if (_selected.isNotEmpty)
            Wrap(
              spacing: 6,
              children: [
                for (final user in _selected)
                  InputChip(
                    label: Text(user.label),
                    onDeleted: () => _toggle(user),
                  ),
              ],
            ),
          TextField(
            controller: _query,
            autofocus: true,
            decoration: const InputDecoration(
              hintText: 'Search by name',
              prefixIcon: Icon(Icons.search),
            ),
            onChanged: _onChanged,
          ),
          const SizedBox(height: 8),
          SizedBox(
            height: 280,
            child: _searching
                ? const Center(child: CircularProgressIndicator())
                : ListView.builder(
                    itemCount: _results.length,
                    itemBuilder: (context, index) {
                      final user = _results[index];
                      final picked = _selected.any((item) => item.userId == user.userId);
                      return ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(user.label),
                        subtitle: (user.username ?? '').isEmpty
                            ? null
                            : Text('@${user.username}'),
                        trailing: Icon(picked ? Icons.check_circle : Icons.circle_outlined),
                        onTap: () => _toggle(user),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
