let s = ref 0
let () = for i = 1 to 10 do s := !s + i done
let () = print_int !s; print_newline ()
let () = for i = 3 downto 1 do print_int i done; print_newline ()
let n = ref 27 and steps = ref 0
let () =
  while !n <> 1 do
    n := if !n mod 2 = 0 then !n / 2 else 3 * !n + 1;
    incr steps
  done
let () = print_int !steps; print_newline ()
let () =
  for i = 1 to 3 do
    for j = 1 to 3 do
      print_int (i * j); print_char ' '
    done;
    print_newline ()
  done
let () = for _i = 1 to 0 do print_string "never" done; print_endline "ok"
