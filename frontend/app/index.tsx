// Route index → land on the assistant, which is the surface the owner talks to.
import { Redirect } from "expo-router";
export default function Index() {
  return <Redirect href="/(tabs)/avatar" />;
}
