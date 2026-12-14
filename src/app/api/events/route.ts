import { NextRequest, NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { isAdminRequest } from "@/lib/adminAuth";
import { generateAccessCode } from "@/lib/accessCode";

export const runtime = "nodejs";

// Liste complète des événements, codes d'accès compris, pour Admin → Événements.
// Les codes ne sont lisibles que par le serveur (la clé publique du navigateur
// n'y a pas accès, voir migration_codes_acces_prives.sql) : cette page passe
// donc par ici, derrière le mot de passe admin.
export async function GET(req: NextRequest) {
  if (!(await isAdminRequest(req))) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const { data, error } = await supabaseServer
    .from("events")
    .select("id, nom, is_active, is_test, code_acces, created_at")
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}

export async function POST(req: NextRequest) {
  if (!(await isAdminRequest(req))) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const nom = (body.nom ?? "").trim();
  if (!nom) return NextResponse.json({ error: "Nom de l'événement requis" }, { status: 400 });

  const { data, error } = await supabaseServer
    .from("events")
    .insert({ nom, code_acces: generateAccessCode() })
    .select()
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data, { status: 201 });
}
