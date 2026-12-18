import { Tabs } from "expo-router";

// Lean MVP navigation: Chats | Mood | Profile (zero empty/locked tabs)
export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: "#141024" },
        headerTintColor: "#F4F2FF",
        tabBarStyle: {
          backgroundColor: "#1B1630",
          borderTopColor: "#2D254D",
        },
        tabBarActiveTintColor: "#A6F4C5",
        tabBarInactiveTintColor: "#9E96C2",
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Chats" }} />
      <Tabs.Screen name="mood" options={{ title: "Mood" }} />
      <Tabs.Screen name="profile" options={{ title: "Profile" }} />
    </Tabs>
  );
}
