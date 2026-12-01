import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { usePwaInstall } from '../pwa/use-pwa-install';
import { colors, fonts, radius } from './theme';

export function InstallAppButton() {
  const { visible, install } = usePwaInstall();
  const [manualMessage, setManualMessage] = useState<string | null>(null);

  if (!visible) return null;

  const handlePress = async () => {
    const message = await install();
    if (message) {
      setManualMessage((prev) => (prev ? null : message));
    }
  };

  return (
    <View style={styles.wrapper}>
      <Pressable
        onPress={handlePress}
        hitSlop={10}
        accessibilityRole="button"
        style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
      >
        <Text style={styles.label}>Instalar la app</Text>
      </Pressable>
      {manualMessage && (
        <Pressable
          onPress={() => setManualMessage(null)}
          accessibilityRole="alert"
          style={styles.notice}
        >
          <Text style={styles.noticeText}>{manualMessage}</Text>
          <Text style={styles.dismissText}>Toca para cerrar</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    marginTop: 16,
  },
  button: {
    alignSelf: 'center',
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.disabled,
    minHeight: 36,
    justifyContent: 'center',
  },
  buttonPressed: {
    backgroundColor: colors.disabled,
  },
  label: {
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.disabledText,
  },
  notice: {
    marginTop: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.control,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.disabled,
    maxWidth: 320,
  },
  noticeText: {
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.dark,
    textAlign: 'center',
    lineHeight: 18,
  },
  dismissText: {
    fontFamily: fonts.regular,
    fontSize: 11,
    color: colors.disabledText,
    textAlign: 'center',
    marginTop: 4,
  },
});
