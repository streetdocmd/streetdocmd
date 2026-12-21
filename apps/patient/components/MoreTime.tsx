import { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet, Alert, ActivityIndicator } from "react-native";
import { supabase } from "../lib/supabase";

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit" });

type Option = { label: string; minutes: number };

function Choices({ options, busy, onPick }: { options: Option[]; busy: number | null; onPick: (m: number) => void }) {
  return (
    <View style={s.row}>
      {options.map(o => (
        <TouchableOpacity key={o.minutes} style={s.btn} onPress={() => onPick(o.minutes)} disabled={busy !== null}
          accessibilityRole="button">
          {busy === o.minutes
            ? <ActivityIndicator size="small" color="#1E6FD9" />
            : <Text style={s.btnText}>{o.label}</Text>}
        </TouchableOpacity>
      ))}
    </View>
  );
}

/**
 * While a provider or lab is deciding: wait longer instead of the request
 * moving on to the next one (migration 083, up to 4 hours in total).
 */
export function GiveMoreTime({ kind, id, who, onDone }: {
  kind: "booking" | "lab_order"; id: string; who: string; onDone?: () => void;
}) {
  const [busy, setBusy] = useState<number | null>(null);

  async function extend(minutes: number) {
    setBusy(minutes);
    const { data, error } = await supabase.rpc("give_more_time", { p_kind: kind, p_id: id, p_minutes: minutes });
    setBusy(null);
    if (error) { Alert.alert("Couldn't add more time", error.message); return; }
    Alert.alert("Done", `${who} now has until ${time(String(data))} to accept.`);
    onDone?.();
  }

  return (
    <View style={s.box}>
      <Text style={s.title}>Happy to wait for {who}?</Text>
      <Choices options={[{ label: "Wait 15 more min", minutes: 15 }, { label: "Wait 1 more hour", minutes: 60 }]}
        busy={busy} onPick={extend} />
    </View>
  );
}

/**
 * After the provider ran out of time: send the same request to them again,
 * with longer to accept, without booking or paying again (migration 084).
 */
export function AskAgain({ bookingId, onDone }: { bookingId: string; onDone?: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);

  async function reopen(minutes: number) {
    setBusy(minutes);
    const { data, error } = await supabase.rpc("reopen_booking", { p_booking_id: bookingId, p_minutes: minutes });
    setBusy(null);
    if (error) { Alert.alert("Couldn't send it again", error.message); return; }
    Alert.alert("Request sent again", `Your provider has until ${time(String(data))} to accept. We'll let you know when they do.`);
    onDone?.();
  }

  return (
    <View style={s.box}>
      <Text style={s.title}>Ask the same provider again</Text>
      <Text style={s.hint}>They missed your request. Send it again and give them longer to accept.</Text>
      <Choices options={[{ label: "Wait up to 1 hour", minutes: 60 }, { label: "Wait up to 4 hours", minutes: 240 }]}
        busy={busy} onPick={reopen} />
    </View>
  );
}

const s = StyleSheet.create({
  box: { marginTop: 10, padding: 10, borderRadius: 8, backgroundColor: "#F3F7FD", gap: 8 },
  title: { fontSize: 13, fontWeight: "700", color: "#111827" },
  hint: { fontSize: 12, color: "#6B7280", marginTop: -4 },
  row: { flexDirection: "row", gap: 8 },
  btn: {
    flex: 1, minHeight: 40, borderWidth: 1, borderColor: "#BFD4F2", borderRadius: 8,
    alignItems: "center", justifyContent: "center", backgroundColor: "#fff", paddingHorizontal: 6,
  },
  btnText: { color: "#1E6FD9", fontWeight: "600", fontSize: 13, textAlign: "center" },
});
