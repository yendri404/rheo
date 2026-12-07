import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { usePwaInstall } from '../pwa/use-pwa-install';
import { colors, fonts, radius } from './theme';

export function InstallAppButton() {
  const { visible, install } = usePwaInstall();
  const [manualMessage, setManualMessage] = useState<string | null>(null);

  if (!visible) return null;

  const handlePress = async () => {
    const message = await install();
    if (message) {
      setManualMessage(message);
    }
  };

  const closeModal = () => setManualMessage(null);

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
      <Modal visible={manualMessage !== null} transparent animationType="fade" onRequestClose={closeModal}>
        <Pressable style={styles.backdrop} onPress={closeModal} accessibilityLabel="Cerrar">
          <Pressable
            style={styles.card}
            accessibilityRole="alert"
            onPress={(e) => {
              e.stopPropagation?.();
            }}
          >
            <Text style={styles.modalTitle}>Instalar la app</Text>
            {manualMessage && <Text style={styles.modalMessage}>{manualMessage}</Text>}
            <View style={styles.actions}>
              <Pressable
                onPress={closeModal}
                accessibilityRole="button"
                style={({ pressed }) => [styles.dismissButton, pressed && styles.dismissButtonPressed]}
              >
                <Text style={styles.dismissButtonLabel}>Entendido</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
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
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(34, 57, 58, 0.55)',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: colors.background,
    borderRadius: radius.sheet,
    padding: 24,
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
  },
  modalTitle: {
    fontFamily: fonts.bold,
    fontSize: 20,
    color: colors.dark,
  },
  modalMessage: {
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.dark,
    marginTop: 10,
    lineHeight: 21,
  },
  actions: {
    flexDirection: 'row',
    marginTop: 22,
  },
  dismissButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.control,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dismissButtonPressed: {
    opacity: 0.85,
  },
  dismissButtonLabel: {
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.background,
  },
});
