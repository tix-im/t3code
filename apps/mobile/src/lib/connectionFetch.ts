import { fetch as expoFetch } from "expo/fetch";
import { adaptFetch } from "../../plugins/connections";

export const fetch = adaptFetch(expoFetch);
