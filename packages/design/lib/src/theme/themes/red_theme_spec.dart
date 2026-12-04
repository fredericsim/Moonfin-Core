import 'package:flutter/material.dart';

import '../app_colors.dart';
import '../theme_spec.dart';

/// Cinema-style dark chrome, white focus fills and a bold red accent.
const redThemeSpec = ThemeSpec(
  id: 'red',
  displayName: 'Red',
  colors: ThemeColorTokens(
    background: Color(0xFF141414),
    onBackground: AppColors.white,
    surface: Color(0xFF1F1F1F),
    onSurface: AppColors.white,
    surfaceVariant: Color(0xFF2A2A2A),
    card: Color(0xFF202020),
    scrim: Color(0xCC000000),
    accent: Color(0xFFE50914),
    onAccent: AppColors.white,
    buttonNormal: Color(0xFF2A2A2A),
    buttonFocused: AppColors.white,
    buttonDisabled: Color(0xFF1E1E1E),
    buttonActive: Color(0xFFB20710),
    onButtonNormal: AppColors.white,
    onButtonFocused: Color(0xFF141414),
    onButtonDisabled: Color(0xFF808080),
    inputBackground: Color(0xFF2A2A2A),
    inputFocused: Color(0xFF333333),
    inputBorder: Color(0xFF4D4D4D),
    inputBorderFocused: Color(0xFFE50914),
    rangeTrack: Color(0xFF4D4D4D),
    rangeProgress: Color(0xFFE50914),
    rangeThumb: Color(0xFFE50914),
    seekbarBuffered: Color(0x80FFFFFF),
    badgeBackground: Color(0xFFE50914),
    onBadge: AppColors.white,
    badgeUnplayed: Color(0xFFE50914),
    badgeWatched: AppColors.green500,
    recordingActive: Color(0xFFE50914),
    recordingScheduled: AppColors.orange500,
  ),
  borders: ThemeBorderTokens(
    cardBorder: BorderSide(color: Colors.transparent),
    chipBorder: BorderSide(color: Color(0xFF4D4D4D)),
    focusBorder: BorderSide(color: Color(0xFFE50914), width: 2),
    cardRadius: BorderRadius.all(Radius.circular(4)),
    chipRadius: BorderRadius.all(Radius.circular(4)),
    chipBackground: Color(0x1FFFFFFF),
    focusGlow: [],
  ),
);
