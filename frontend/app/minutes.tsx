import React, { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator, Modal, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { api, ActionItem, MeetingMinutes, MeetingTaskSummary } from "@/src/api";
import { showToast } from "@/src/toast";
import { C, F, R, SP } from "@/src/theme";

const DEPARTMENTS = ["General", "Front Office", "Housekeeping", "Food & Beverage", "Maintenance", "Wellness"];
const PRIORITIES = ["low", "medium", "high"] as const;

type TaskDraft = { title: string; assignee: string; due_date: string | null; priority: "low" | "medium" | "high" };
const emptyTask = (): TaskDraft => ({ title: "", assignee: "", due_date: null, priority: "medium" });

const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  open: { label: "Open", color: C.error, bg: C.errorBg },
  in_progress: { label: "In Progress", color: C.warn, bg: C.warnBg },
  resolved: { label: "Resolved", color: C.success, bg: C.successBg },
};

function dueOptions() {
  const d = (days: number) => {
    const dt = new Date();
    dt.setDate(dt.getDate() + days);
    return dt.toISOString().slice(0, 10);
  };
  return [
    { label: "Default (24h)", value: null as string | null },
    { label: "Today", value: d(0) },
    { label: "Tomorrow", value: d(1) },
    { label: "In 3 days", value: d(3) },
    { label: "Next week", value: d(7) },
  ];
}

function SummaryChip({ icon, color, label }: { icon: any; color: string; label: string }) {
  return (
    <View style={styles.summaryChip}>
      <Ionicons name={icon} size={12} color={color} />
      <Text style={[styles.summaryChipText, { color }]}>{label}</Text>
    </View>
  );
}

function TaskSummaryRow({ s }: { s: MeetingTaskSummary }) {
  if (s.total === 0) return <Text style={styles.cardMetaSmall}>No tasks allocated</Text>;
  return (
    <View style={styles.summaryRow}>
      {s.resolved_on_time > 0 && <SummaryChip icon="checkmark-circle" color={C.success} label={`${s.resolved_on_time} on time`} />}
      {s.resolved_late > 0 && <SummaryChip icon="time" color={C.warn} label={`${s.resolved_late} late`} />}
      {s.overdue > 0 && <SummaryChip icon="alert-circle" color={C.error} label={`${s.overdue} overdue`} />}
      {s.pending > 0 && <SummaryChip icon="ellipse-outline" color={C.text3} label={`${s.pending} pending`} />}
    </View>
  );
}

export default function MeetingMinutesScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [minutes, setMinutes] = useState<MeetingMinutes[]>([]);
  const [selected, setSelected] = useState<MeetingMinutes | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addingTask, setAddingTask] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [filterDept, setFilterDept] = useState<string | null>(null);

  const [department, setDepartment] = useState("General");
  const [title, setTitle] = useState("HOD Meeting");
  const [attendeesText, setAttendeesText] = useState("");
  const [notes, setNotes] = useState("");
  const [tasks, setTasks] = useState<TaskDraft[]>([emptyTask()]);
  const [newTask, setNewTask] = useState<TaskDraft>(emptyTask());

  const load = useCallback(async () => {
    try {
      const m = await api<MeetingMinutes[]>("/meeting-minutes");
      setMinutes(m);
    } catch (e: any) {
      showToast(e.message, "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const overall = minutes.reduce(
    (acc, m) => {
      acc.resolved += m.task_summary.resolved_on_time + m.task_summary.resolved_late;
      acc.onTime += m.task_summary.resolved_on_time;
      return acc;
    },
    { resolved: 0, onTime: 0 }
  );
  const onTimePct = overall.resolved > 0 ? Math.round((overall.onTime / overall.resolved) * 100) : null;

  const activeDepartments = useMemo(
    () => DEPARTMENTS.filter((d) => minutes.some((m) => m.department === d)),
    [minutes]
  );

  const sections = useMemo(() => {
    const filtered = filterDept ? minutes.filter((m) => m.department === filterDept) : minutes;
    const byDate = new Map<string, MeetingMinutes[]>();
    for (const m of filtered) {
      if (!byDate.has(m.date)) byDate.set(m.date, []);
      byDate.get(m.date)!.push(m);
    }
    return Array.from(byDate.entries()).map(([date, data]) => ({
      title: new Date(date + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short", year: "numeric" }),
      data,
    }));
  }, [minutes, filterDept]);

  const openDetail = async (m: MeetingMinutes) => {
    setSelected(m);
    setDetailLoading(true);
    try {
      const full = await api<MeetingMinutes>(`/meeting-minutes/${m.id}`);
      setSelected(full);
    } catch (e: any) {
      showToast(e.message, "error");
    } finally {
      setDetailLoading(false);
    }
  };

  const resetForm = () => {
    setDepartment("General");
    setTitle("HOD Meeting");
    setAttendeesText("");
    setNotes("");
    setTasks([emptyTask()]);
  };

  const createMinutes = async () => {
    const cleanTasks = tasks
      .filter((t) => t.title.trim())
      .map((t) => ({
        title: t.title.trim(),
        assignee: t.assignee.trim() || null,
        due_date: t.due_date,
        priority: t.priority,
        department,
      }));
    const attendees = attendeesText.split(",").map((a) => a.trim()).filter(Boolean);
    setSaving(true);
    try {
      await api("/meeting-minutes", {
        method: "POST",
        body: JSON.stringify({ department, title: title.trim() || "HOD Meeting", attendees, notes, tasks: cleanTasks }),
      });
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      setShowAdd(false);
      resetForm();
      showToast("Meeting minutes posted");
      load();
    } catch (e: any) {
      showToast(e.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const addTaskToSelected = async () => {
    if (!selected || !newTask.title.trim()) {
      showToast("Task title is required", "error");
      return;
    }
    setAddingTask(true);
    try {
      await api(`/meeting-minutes/${selected.id}/tasks`, {
        method: "POST",
        body: JSON.stringify({
          title: newTask.title.trim(),
          assignee: newTask.assignee.trim() || null,
          due_date: newTask.due_date,
          priority: newTask.priority,
        }),
      });
      setNewTask(emptyTask());
      showToast("Task allocated");
      const full = await api<MeetingMinutes>(`/meeting-minutes/${selected.id}`);
      setSelected(full);
      load();
    } catch (e: any) {
      showToast(e.message, "error");
    } finally {
      setAddingTask(false);
    }
  };

  const deleteMinutes = async () => {
    if (!selected) return;
    try {
      await api(`/meeting-minutes/${selected.id}`, { method: "DELETE" });
      showToast("Meeting minutes deleted");
      setSelected(null);
      load();
    } catch (e: any) {
      showToast(e.message, "error");
    }
  };

  const generateSummary = async () => {
    if (!selected) return;
    setGenerating(true);
    try {
      const res = await api<{ summary: string }>(`/meeting-minutes/${selected.id}/summary`, { method: "POST" });
      setSelected((s) => (s ? { ...s, ai_summary: res.summary } : s));
      load();
    } catch (e: any) {
      showToast(e.message, "error");
    } finally {
      setGenerating(false);
    }
  };

  const wasOnTime = (t: ActionItem) => !!t.resolved_at && !!t.due_date && t.resolved_at.slice(0, 10) <= t.due_date;

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + SP.sm }]}>
        <Pressable testID="minutes-back-button" onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={24} color={C.text} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>HOD Meeting Minutes</Text>
          {onTimePct != null && (
            <Text style={styles.headerSub} testID="minutes-ontime-pct">{onTimePct}% of tasks completed on time</Text>
          )}
        </View>
        <Pressable testID="add-minutes-button" style={styles.addBtn} onPress={() => setShowAdd(true)}>
          <Ionicons name="add" size={22} color={C.onGold} />
        </Pressable>
      </View>

      {activeDepartments.length > 1 && (
        <View style={styles.filterBar}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.wrapRow}>
            <Pressable testID="minutes-filter-all" style={[styles.selChip, filterDept === null && styles.selChipActive]} onPress={() => setFilterDept(null)}>
              <Text style={[styles.selChipText, filterDept === null && { color: C.onGold }]}>All</Text>
            </Pressable>
            {activeDepartments.map((d) => (
              <Pressable key={d} testID={`minutes-filter-${d}`} style={[styles.selChip, filterDept === d && styles.selChipActive]} onPress={() => setFilterDept(d)}>
                <Text style={[styles.selChipText, filterDept === d && { color: C.onGold }]}>{d}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={C.gold} size="large" /></View>
      ) : (
        <SectionList
          testID="minutes-list"
          sections={sections}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: SP.lg, paddingBottom: SP.xl }}
          stickySectionHeadersEnabled={false}
          ListEmptyComponent={
            <View style={styles.emptyBox} testID="minutes-empty">
              <Ionicons name="document-text-outline" size={28} color={C.text3} />
              <Text style={styles.emptyText}>No minutes posted yet. Tap + after today's HOD meeting.</Text>
            </View>
          }
          renderSectionHeader={({ section }) => (
            <Text style={styles.sectionHeader}>{section.title}</Text>
          )}
          renderItem={({ item }) => (
            <Pressable style={styles.card} testID={`minutes-card-${item.id}`} onPress={() => openDetail(item)}>
              <View style={styles.cardTop}>
                <View style={styles.iconWrap}>
                  <Ionicons name="document-text-outline" size={20} color={C.gold} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{item.title}</Text>
                  <Text style={styles.cardMeta}>
                    {item.department}
                    {item.attendees.length > 0 ? ` · ${item.attendees.length} attendee${item.attendees.length > 1 ? "s" : ""}` : ""}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={C.text3} />
              </View>
              {!!item.notes && <Text style={styles.cardNotes} numberOfLines={2}>{item.notes}</Text>}
              <TaskSummaryRow s={item.task_summary} />
            </Pressable>
          )}
        />
      )}

      {/* Create minutes sheet */}
      <Modal visible={showAdd} transparent animationType="slide" onRequestClose={() => setShowAdd(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalBackdrop}>
          <Pressable style={{ flex: 1 }} onPress={() => setShowAdd(false)} />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + SP.lg }]}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>Post HOD Minutes</Text>

            <ScrollView style={{ maxHeight: 520 }} showsVerticalScrollIndicator={false}>
              <Text style={styles.label}>Department</Text>
              <View style={styles.wrapRow}>
                {DEPARTMENTS.map((d) => (
                  <Pressable key={d} testID={`minutes-dept-${d}`} style={[styles.selChip, department === d && styles.selChipActive]} onPress={() => setDepartment(d)}>
                    <Text style={[styles.selChipText, department === d && { color: C.onGold }]}>{d}</Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.label}>Title</Text>
              <TextInput testID="minutes-title-input" style={styles.input} placeholder="e.g. Morning HOD Briefing" placeholderTextColor={C.text3} value={title} onChangeText={setTitle} />

              <Text style={styles.label}>Attendees (comma separated)</Text>
              <TextInput testID="minutes-attendees-input" style={styles.input} placeholder="GM, HOD Housekeeping, HOD F&B" placeholderTextColor={C.text3} value={attendeesText} onChangeText={setAttendeesText} />

              <Text style={styles.label}>Minutes / Notes</Text>
              <TextInput
                testID="minutes-notes-input"
                style={[styles.input, styles.textArea]}
                placeholder="Key discussion points..."
                placeholderTextColor={C.text3}
                value={notes}
                onChangeText={setNotes}
                multiline
              />

              <View style={styles.sectionRow}>
                <Text style={styles.label}>Tasks to allocate</Text>
                <Pressable testID="minutes-add-task-row" onPress={() => setTasks((t) => [...t, emptyTask()])}>
                  <Ionicons name="add-circle-outline" size={20} color={C.gold} />
                </Pressable>
              </View>

              {tasks.map((t, idx) => (
                <View key={idx} style={styles.taskDraftCard}>
                  <View style={styles.taskDraftRow}>
                    <TextInput
                      testID={`minutes-task-title-${idx}`}
                      style={[styles.input, { flex: 1 }]}
                      placeholder="Task title"
                      placeholderTextColor={C.text3}
                      value={t.title}
                      onChangeText={(v) => setTasks((arr) => arr.map((x, i) => (i === idx ? { ...x, title: v } : x)))}
                    />
                    {tasks.length > 1 && (
                      <Pressable testID={`minutes-remove-task-${idx}`} style={styles.iconBtn} onPress={() => setTasks((arr) => arr.filter((_, i) => i !== idx))}>
                        <Ionicons name="trash-outline" size={16} color={C.text3} />
                      </Pressable>
                    )}
                  </View>
                  <TextInput
                    testID={`minutes-task-assignee-${idx}`}
                    style={styles.input}
                    placeholder="Assignee (optional)"
                    placeholderTextColor={C.text3}
                    value={t.assignee}
                    onChangeText={(v) => setTasks((arr) => arr.map((x, i) => (i === idx ? { ...x, assignee: v } : x)))}
                  />
                  <View style={styles.wrapRow}>
                    {dueOptions().map((o) => (
                      <Pressable
                        key={o.label}
                        testID={`minutes-task-due-${idx}-${o.label.replace(/\s+/g, "-")}`}
                        style={[styles.selChipSm, t.due_date === o.value && styles.selChipActive]}
                        onPress={() => setTasks((arr) => arr.map((x, i) => (i === idx ? { ...x, due_date: o.value } : x)))}
                      >
                        <Text style={[styles.selChipText, t.due_date === o.value && { color: C.onGold }]}>{o.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <View style={styles.wrapRow}>
                    {PRIORITIES.map((p) => (
                      <Pressable
                        key={p}
                        testID={`minutes-task-priority-${idx}-${p}`}
                        style={[styles.selChipSm, t.priority === p && styles.selChipActive]}
                        onPress={() => setTasks((arr) => arr.map((x, i) => (i === idx ? { ...x, priority: p } : x)))}
                      >
                        <Text style={[styles.selChipText, t.priority === p && { color: C.onGold }]}>{p[0].toUpperCase() + p.slice(1)}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>

            <Pressable testID="save-minutes-button" style={[styles.cta, saving && { opacity: 0.6 }]} onPress={createMinutes} disabled={saving}>
              {saving ? <ActivityIndicator color={C.onGold} /> : <Text style={styles.ctaText}>Post Minutes</Text>}
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Detail sheet */}
      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalBackdrop}>
          <Pressable style={{ flex: 1 }} onPress={() => setSelected(null)} />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + SP.lg, maxHeight: "88%" }]}>
            <View style={styles.sheetHandle} />
            {selected && (
              <>
                <View style={styles.detailHeaderRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.sheetTitle}>{selected.title}</Text>
                    <Text style={styles.cardMeta}>
                      {selected.department} · {new Date(selected.date + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
                    </Text>
                  </View>
                  <Pressable testID="delete-minutes-button" style={styles.iconBtn} onPress={deleteMinutes}>
                    <Ionicons name="trash-outline" size={18} color={C.error} />
                  </Pressable>
                </View>

                <ScrollView style={{ marginTop: SP.md }} showsVerticalScrollIndicator={false}>
                  {selected.attendees.length > 0 && (
                    <>
                      <Text style={styles.label}>Attendees</Text>
                      <View style={styles.wrapRow}>
                        {selected.attendees.map((a, i) => (
                          <View key={i} style={styles.attendeeChip}><Text style={styles.selChipText}>{a}</Text></View>
                        ))}
                      </View>
                    </>
                  )}

                  {!!selected.notes && (
                    <>
                      <Text style={styles.label}>Minutes</Text>
                      <Text style={styles.notesText}>{selected.notes}</Text>
                    </>
                  )}

                  <View style={styles.summaryCard} testID="minutes-ai-summary-card">
                    <View style={styles.summaryHeader}>
                      <Ionicons name="sparkles" size={18} color={C.gold} />
                      <Text style={styles.summaryTitle}>AI Summary</Text>
                    </View>
                    {selected.ai_summary ? (
                      <Text style={styles.summaryText} testID="minutes-ai-summary-text">{selected.ai_summary}</Text>
                    ) : (
                      <Pressable
                        testID="minutes-generate-summary-button"
                        style={[styles.generateBtn, generating && { opacity: 0.6 }]}
                        onPress={generateSummary}
                        disabled={generating}
                      >
                        {generating ? (
                          <>
                            <ActivityIndicator color={C.onGold} size="small" />
                            <Text style={styles.generateText}>Summarising…</Text>
                          </>
                        ) : (
                          <>
                            <Ionicons name="sparkles-outline" size={16} color={C.onGold} />
                            <Text style={styles.generateText}>Generate AI Summary</Text>
                          </>
                        )}
                      </Pressable>
                    )}
                  </View>

                  <Text style={styles.label}>Tasks allocated</Text>
                  <TaskSummaryRow s={selected.task_summary} />

                  {detailLoading ? (
                    <ActivityIndicator color={C.gold} style={{ marginTop: SP.md }} />
                  ) : (
                    (selected.tasks || []).map((t) => {
                      const meta = STATUS_META[t.status];
                      const overdue = t.status !== "resolved" && !!t.due_date && t.due_date < new Date().toISOString().slice(0, 10);
                      return (
                        <View key={t.id} style={styles.taskRow} testID={`minutes-task-${t.id}`}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.taskTitle} numberOfLines={1}>{t.title}</Text>
                            <Text style={[styles.cardMetaSmall, overdue && { color: C.error }]}>
                              {t.assignee ? `${t.assignee} · ` : ""}
                              {t.due_date ? `Due ${new Date(t.due_date + "T00:00:00").toLocaleDateString()}` : "No due date"}
                              {overdue ? " · Overdue" : ""}
                              {t.status === "resolved" ? (wasOnTime(t) ? " · On time" : " · Late") : ""}
                            </Text>
                          </View>
                          <View style={[styles.statusPill, { backgroundColor: meta.bg }]}>
                            <Text style={[styles.statusText, { color: meta.color }]}>{meta.label}</Text>
                          </View>
                        </View>
                      );
                    })
                  )}

                  <Text style={styles.label}>Allocate a new task</Text>
                  <TextInput
                    testID="minutes-newtask-title"
                    style={styles.input}
                    placeholder="Task title"
                    placeholderTextColor={C.text3}
                    value={newTask.title}
                    onChangeText={(v) => setNewTask((x) => ({ ...x, title: v }))}
                  />
                  <TextInput
                    testID="minutes-newtask-assignee"
                    style={styles.input}
                    placeholder="Assignee (optional)"
                    placeholderTextColor={C.text3}
                    value={newTask.assignee}
                    onChangeText={(v) => setNewTask((x) => ({ ...x, assignee: v }))}
                  />
                  <View style={styles.wrapRow}>
                    {dueOptions().map((o) => (
                      <Pressable
                        key={o.label}
                        testID={`minutes-newtask-due-${o.label.replace(/\s+/g, "-")}`}
                        style={[styles.selChipSm, newTask.due_date === o.value && styles.selChipActive]}
                        onPress={() => setNewTask((x) => ({ ...x, due_date: o.value }))}
                      >
                        <Text style={[styles.selChipText, newTask.due_date === o.value && { color: C.onGold }]}>{o.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <Pressable testID="minutes-newtask-submit" style={[styles.cta, addingTask && { opacity: 0.6 }]} onPress={addTaskToSelected} disabled={addingTask}>
                    {addingTask ? <ActivityIndicator color={C.onGold} /> : <Text style={styles.ctaText}>Allocate Task</Text>}
                  </Pressable>
                </ScrollView>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  header: {
    flexDirection: "row", alignItems: "center", gap: SP.sm, backgroundColor: "#181818",
    borderBottomWidth: 1, borderBottomColor: C.border, paddingHorizontal: SP.lg, paddingBottom: SP.md,
  },
  backBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center", marginLeft: -SP.sm },
  headerTitle: { color: C.text, fontSize: 22, fontFamily: F.display },
  headerSub: { color: C.goldSoft, fontSize: 12, marginTop: 2 },
  addBtn: { width: 40, height: 40, borderRadius: R.pill, backgroundColor: C.gold, alignItems: "center", justifyContent: "center" },
  emptyBox: { alignItems: "center", gap: SP.md, paddingTop: SP.xxl * 2, paddingHorizontal: SP.xl },
  emptyText: { color: C.text3, fontSize: 13, textAlign: "center" },
  filterBar: {
    backgroundColor: "#181818", borderBottomWidth: 1, borderBottomColor: C.border,
    paddingHorizontal: SP.lg, paddingVertical: SP.sm,
  },
  sectionHeader: { color: C.goldSoft, fontSize: 13, fontFamily: F.display, marginTop: SP.sm, marginBottom: SP.sm },
  summaryCard: { backgroundColor: C.surface, borderRadius: R.lg, padding: SP.xl, borderWidth: 1, borderColor: C.goldDeep, gap: SP.md, marginTop: SP.md, marginBottom: SP.sm },
  summaryHeader: { flexDirection: "row", alignItems: "center", gap: SP.sm },
  summaryTitle: { color: C.text, fontSize: 18, fontFamily: F.display },
  summaryText: { color: C.text2, fontSize: 14, lineHeight: 22 },
  generateBtn: { backgroundColor: C.gold, borderRadius: R.md, minHeight: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: SP.sm },
  generateText: { color: C.onGold, fontSize: 14, fontWeight: "500" },
  card: {
    backgroundColor: C.surface, borderRadius: R.lg, padding: SP.lg, marginBottom: SP.md,
    borderWidth: 1, borderColor: C.border, gap: SP.sm,
  },
  cardTop: { flexDirection: "row", alignItems: "center", gap: SP.md },
  iconWrap: { width: 42, height: 42, borderRadius: R.md, backgroundColor: C.goldDeep, alignItems: "center", justifyContent: "center" },
  cardTitle: { color: C.text, fontSize: 16, fontFamily: F.display },
  cardMeta: { color: C.text3, fontSize: 12, marginTop: 2 },
  cardMetaSmall: { color: C.text3, fontSize: 12 },
  cardNotes: { color: C.text2, fontSize: 13 },
  summaryRow: { flexDirection: "row", flexWrap: "wrap", gap: SP.xs },
  summaryChip: {
    flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: C.surface2,
    borderRadius: R.pill, paddingHorizontal: SP.sm, paddingVertical: 3, borderWidth: 1, borderColor: C.border,
  },
  summaryChipText: { fontSize: 11 },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)" },
  sheet: {
    backgroundColor: C.surface, borderTopLeftRadius: R.lg, borderTopRightRadius: R.lg,
    padding: SP.xl, gap: SP.md,
  },
  sheetHandle: { alignSelf: "center", width: 40, height: 4, borderRadius: R.pill, backgroundColor: C.borderStrong },
  sheetTitle: { color: C.text, fontSize: 22, fontFamily: F.display },
  detailHeaderRow: { flexDirection: "row", alignItems: "flex-start", gap: SP.sm },
  label: { color: C.text2, fontSize: 13, marginTop: SP.md, marginBottom: SP.sm },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: SP.sm },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  selChip: {
    paddingHorizontal: SP.md, height: 36, borderRadius: R.sm, backgroundColor: C.surface2,
    borderWidth: 1, borderColor: C.border, alignItems: "center", justifyContent: "center",
  },
  selChipSm: {
    paddingHorizontal: SP.sm, height: 30, borderRadius: R.sm, backgroundColor: C.surface2,
    borderWidth: 1, borderColor: C.border, alignItems: "center", justifyContent: "center",
  },
  selChipActive: { backgroundColor: C.gold, borderColor: C.gold },
  selChipText: { color: C.text2, fontSize: 12 },
  attendeeChip: {
    paddingHorizontal: SP.md, height: 32, borderRadius: R.pill, backgroundColor: C.surface2,
    borderWidth: 1, borderColor: C.border, alignItems: "center", justifyContent: "center",
  },
  input: {
    backgroundColor: C.surface2, borderRadius: R.md, borderWidth: 1, borderColor: C.border,
    color: C.text, paddingHorizontal: SP.lg, minHeight: 48, fontSize: 15, marginBottom: SP.sm,
  },
  textArea: { minHeight: 90, paddingTop: SP.md, textAlignVertical: "top" },
  taskDraftCard: {
    backgroundColor: C.surface2, borderRadius: R.md, borderWidth: 1, borderColor: C.border,
    padding: SP.md, marginBottom: SP.md, gap: SP.xs,
  },
  taskDraftRow: { flexDirection: "row", alignItems: "center", gap: SP.sm },
  iconBtn: { width: 36, height: 36, borderRadius: R.md, backgroundColor: C.surface2, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: C.border },
  notesText: { color: C.text2, fontSize: 14, lineHeight: 20 },
  taskRow: {
    flexDirection: "row", alignItems: "center", gap: SP.sm, backgroundColor: C.surface2,
    borderRadius: R.md, padding: SP.md, marginBottom: SP.sm, borderWidth: 1, borderColor: C.border,
  },
  taskTitle: { color: C.text, fontSize: 14 },
  statusPill: { borderRadius: R.pill, paddingHorizontal: SP.sm, paddingVertical: 4 },
  statusText: { fontSize: 11, fontWeight: "600" },
  cta: { backgroundColor: C.gold, borderRadius: R.md, minHeight: 50, alignItems: "center", justifyContent: "center", marginTop: SP.sm },
  ctaText: { color: C.onGold, fontSize: 15, fontWeight: "500" },
});
