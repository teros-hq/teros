/**
 * nativeDriver — the `useNativeDriver` value for Animated configs.
 *
 * On web, react-native-web has no native animated module: passing `true`
 * falls back to JS animation anyway AND logs a warning on every call
 * ("Animated: `useNativeDriver` is not supported because the native
 * animated module is missing"). On native it enables the native-thread
 * animation. Pass it as `useNativeDriver: nativeDriver` (the option KEY must
 * stay `useNativeDriver` — a `{ nativeDriver }` shorthand would set an unknown
 * key and RN would warn "`useNativeDriver` was not specified").
 */

import { Platform } from 'react-native';

export const nativeDriver: boolean = Platform.OS === 'web' ? false : true;
