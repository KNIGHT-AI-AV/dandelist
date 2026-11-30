import { Redirect } from "expo-router";

export function NativeFirstLanding() {
  return <Redirect href="/welcome" />;
}

export function ContinueOnPhone() {
  return null;
}
