let h = Hashtbl.create 16
let () = Hashtbl.add h "a" 1; Hashtbl.add h "b" 2; Hashtbl.replace h "a" 10
let () = print_int (Hashtbl.find h "a" + Hashtbl.find h "b"); print_newline ()
let () = print_endline (string_of_bool (Hashtbl.mem h "a" && not (Hashtbl.mem h "z")))
let () = print_int (Hashtbl.length h); print_newline ()
let () = print_endline (match Hashtbl.find_opt h "z" with Some _ -> "some" | None -> "none")
let () = print_endline (try string_of_int (Hashtbl.find h "z") with Not_found -> "nf")
let () = Hashtbl.remove h "b"; print_int (Hashtbl.length h); print_newline ()
let total = Hashtbl.fold (fun _ v acc -> acc + v) h 0
let () = print_int total; print_newline ()
let counts = Hashtbl.create 8
let () = List.iter (fun w ->
  let n = try Hashtbl.find counts w with Not_found -> 0 in
  Hashtbl.replace counts w (n + 1)) ["x"; "y"; "x"; "x"]
let () = print_int (Hashtbl.find counts "x"); print_newline ()
