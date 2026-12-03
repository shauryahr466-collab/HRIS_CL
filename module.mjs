// @ts-check
import { appRoot } from "@prisma/composer";
import attendanceSystemService from "./service.mjs";

export default appRoot("hris-cl", ({ provision }) => {
  provision(attendanceSystemService, { id: "attendancesystem" });
});
