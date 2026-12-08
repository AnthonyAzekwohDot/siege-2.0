"use client";

import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, addDays, startOfWeek, parseISO } from "date-fns";
import { useToday } from "@/hooks/use-date";

import * as queries from "@/lib/queries";
import { getTrainingPhase, planFor, resolvePlace } from "@/lib/constants";
import type { DailyLog, DayOfWeek, Place } from "@/lib/types";
import { WorkoutCard } from "@/components/dashboard/workout-card";

// ============================================================
// Workout — do and log today's session (any day of the week)
// ============================================================

const DAYS: DayOfWeek[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

const SHORT_DAYS: Record<DayOfWeek, string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

// The week follows the live date (useToday), so a page left open past midnight moves to the new day
// and, on a Monday, the new week (16 Nov 2026; it was fixed when the app's code first loaded).
function getDateForDay(day: DayOfWeek, weekStart: Date): string {
  const dayIndex = DAYS.indexOf(day);
  return format(addDays(weekStart, dayIndex), "yyyy-MM-dd");
}

// ---------- Week Overview ----------

function WeekOverview({
  selectedDay,
  onSelectDay,
  todayDow,
  weekStart,
}: {
  selectedDay: DayOfWeek;
  onSelectDay: (day: DayOfWeek) => void;
  todayDow: DayOfWeek;
  weekStart: Date;
}) {

  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1">
      {DAYS.map((day) => {
        const schedule = planFor("home", day); // rest days are the same in both plans
        const isToday = day === todayDow;
        const isSelected = day === selectedDay;
        const isRest = schedule?.isRestDay ?? false;

        return (
          <button
            key={day}
            onClick={() => onSelectDay(day)}
            aria-pressed={isSelected}
            aria-label={`${day}${isToday ? ", today" : ""}`}
            className={`flex flex-col items-center gap-1 px-3 py-2.5 rounded-xl min-w-[52px] transition-all ${
              isSelected
                ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
            }`}
          >
            <span className="text-[10px] font-semibold uppercase">
              {SHORT_DAYS[day]}
            </span>
            <span className="text-lg font-bold">
              {format(addDays(weekStart, DAYS.indexOf(day)), "d")}
            </span>
            {isToday && (
              <div
                className={`w-1.5 h-1.5 rounded-full ${
                  isSelected ? "bg-white" : "bg-[hsl(var(--primary))]"
                }`}
              />
            )}
            {!isToday && isRest && (
              <div className="w-1.5 h-1.5 rounded-full bg-[hsl(var(--muted-foreground))] opacity-40" />
            )}
          </button>
        );
      })}
    </div>
  );
}

// ---------- Main Page ----------

export default function WorkoutPage() {
  const queryClient = useQueryClient();
  const todayKey = useToday();
  const now = useMemo(() => parseISO(todayKey), [todayKey]);
  const weekStart = useMemo(() => startOfWeek(now, { weekStartsOn: 1 }), [now]);
  const todayDow = format(now, "EEEE").toLowerCase() as DayOfWeek;
  const [selectedDay, setSelectedDay] = useState<DayOfWeek>(todayDow);
  // When the day turns, the page turns with it.
  useEffect(() => setSelectedDay(todayDow), [todayDow]);

  const dateKey = getDateForDay(selectedDay, weekStart);

  const { data: dailyLog, isLoading } = useQuery({
    queryKey: ["daily-log", dateKey],
    queryFn: () => queries.getOrCreateDailyLog(dateKey),
  });

  const { data: userProfile } = useQuery({
    queryKey: ["user-profile"],
    queryFn: () => queries.getUserProfile(),
  });

  // Home or gym for the day on screen: its own place, else the place last chosen, else home.
  const place = resolvePlace(dailyLog?.place, userProfile?.training_place);
  const schedule = useMemo(() => planFor(place, selectedDay) ?? null, [place, selectedDay]);

  const placeMutation = useMutation<DailyLog, Error, Place, { previous?: DailyLog }>({
    // In the day's own queue with its set saves (useLogSet): each lands in the order it was made, so a
    // slow answer to an earlier one can never put the old place back on screen.
    scope: { id: `logset-${dateKey}` },
    mutationFn: (next) => queries.setWorkoutPlace(dateKey, next),
    onMutate: async (next) => {
      await queryClient.cancelQueries({ queryKey: ["daily-log", dateKey] });
      const previous = queryClient.getQueryData<DailyLog>(["daily-log", dateKey]);
      if (previous) queryClient.setQueryData(["daily-log", dateKey], { ...previous, place: next });
      return { previous };
    },
    onError: (_err, _arg, context) => {
      if (context?.previous) queryClient.setQueryData(["daily-log", dateKey], context.previous);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(["daily-log", dateKey], data);
      // The choice is also the place other unchosen days open in.
      queryClient.invalidateQueries({ queryKey: ["user-profile"] });
      queryClient.invalidateQueries({ queryKey: ["daily-log"] });
    },
  });

  const phase = useMemo(
    () => getTrainingPhase(userProfile?.sprint_start_date, dateKey),
    [userProfile?.sprint_start_date, dateKey]
  );

  const toggleMorningWalkMutation = useMutation<DailyLog, Error, void, { previous?: DailyLog }>({
    mutationFn: () => queries.toggleMorningWalk(dateKey),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ["daily-log", dateKey] });
      const previous = queryClient.getQueryData<DailyLog>(["daily-log", dateKey]);
      if (previous) {
        queryClient.setQueryData(["daily-log", dateKey], {
          ...previous,
          morning_walk_completed: !previous.morning_walk_completed,
        });
      }
      return { previous };
    },
    onError: (_err, _arg, context) => {
      if (context?.previous) queryClient.setQueryData(["daily-log", dateKey], context.previous);
    },
    onSuccess: (data) => { queryClient.setQueryData(["daily-log", dateKey], data); },
  });

  const toggleEveningWalkMutation = useMutation<DailyLog, Error, void, { previous?: DailyLog }>({
    mutationFn: () => queries.toggleEveningWalk(dateKey),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ["daily-log", dateKey] });
      const previous = queryClient.getQueryData<DailyLog>(["daily-log", dateKey]);
      if (previous) {
        queryClient.setQueryData(["daily-log", dateKey], {
          ...previous,
          evening_walk_completed: !previous.evening_walk_completed,
        });
      }
      return { previous };
    },
    onError: (_err, _arg, context) => {
      if (context?.previous) queryClient.setQueryData(["daily-log", dateKey], context.previous);
    },
    onSuccess: (data) => { queryClient.setQueryData(["daily-log", dateKey], data); },
  });

  // Loading
  // An unchosen day is shown in the place last chosen, which is on the profile: wait for it, never guess home.
  if (isLoading || !dailyLog || (dailyLog.place == null && !userProfile)) {
    return (
      <div className="max-w-2xl mx-auto p-4 pb-12 space-y-4">
        <div className="h-16 bg-[hsl(var(--muted))] rounded-xl animate-pulse" />
        {[...Array(3)].map((_, i) => (
          <div key={i} className="glass-card p-6 h-24 animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-4 pb-12 space-y-4">
      {/* ---------- Week Overview ---------- */}
      <WeekOverview selectedDay={selectedDay} onSelectDay={setSelectedDay} todayDow={todayDow} weekStart={weekStart} />

      {schedule?.isOptional && (
        <span className="inline-block text-[10px] px-2 py-0.5 rounded-full bg-[hsl(var(--chart-4))/0.15] text-[hsl(var(--chart-4))] font-semibold uppercase">
          Optional
        </span>
      )}

      {/* ---------- Today's session — do it, log it ---------- */}
      {schedule && (
        <WorkoutCard
          schedule={schedule}
          date={dateKey}
          exerciseLogs={dailyLog.exercise_logs ?? {}}
          morningWalkCompleted={dailyLog.morning_walk_completed}
          eveningWalkCompleted={dailyLog.evening_walk_completed}
          phase={phase}
          place={place}
          onPlaceChange={(next) => placeMutation.mutate(next)}
          placeSaving={placeMutation.isPending}
          placeError={placeMutation.isError}
          onToggleMorningWalk={() => toggleMorningWalkMutation.mutate()}
          onToggleEveningWalk={() => toggleEveningWalkMutation.mutate()}
        />
      )}
    </div>
  );
}
